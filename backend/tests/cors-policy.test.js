/**
 * cors-policy — verifies the allowlist resolver and the per-request
 * origin callback. The previous CORS config silently allowed every
 * origin via `callback(null, true)`; this test pins the new fail-
 * closed-in-production semantics so a future edit cannot regress.
 */

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const cors = require("cors");
const express = require("express");
const request = require("supertest");

const {
  createCredentialedCorsDelegate,
  createCredentialedCorsOptions,
  resolveAllowedOrigins,
  makeOriginCallback,
  validateAllowedOrigins,
  DEV_FALLBACK,
} = require("../src/middleware/cors-policy");

describe("resolveAllowedOrigins", () => {
  test("parses comma-separated CORS_ORIGINS and trims whitespace", () => {
    const result = resolveAllowedOrigins({
      CORS_ORIGINS: "https://a.example.com, https://b.example.com ,",
    });
    assert.deepEqual(result, ["https://a.example.com", "https://b.example.com"]);
  });

  test("returns the dev localhost fallback when CORS_ORIGINS is empty in development", () => {
    const result = resolveAllowedOrigins({ NODE_ENV: "development" });
    assert.deepEqual(result, DEV_FALLBACK);
    assert.ok(result.includes("http://localhost:3000"));
    assert.ok(result.includes("http://127.0.0.1:3000"));
    assert.notEqual(result, DEV_FALLBACK, "must be a copy, not a reference");
  });

  test("fails closed when CORS_ORIGINS is empty in production", () => {
    assert.throws(
      () => resolveAllowedOrigins({ NODE_ENV: "production" }),
      (error) => {
        assert.equal(error.code, "CORS_ORIGINS_REQUIRED");
        assert.doesNotMatch(error.message, /\.io|https?:\/\//i);
        return true;
      },
    );
  });

  test("respects CORS_ORIGINS in production", () => {
    const result = resolveAllowedOrigins({
      NODE_ENV: "production",
      CORS_ORIGINS: "https://app.example.com",
    });
    assert.deepEqual(result, ["https://app.example.com"]);
  });

  test("rejects credentialed wildcard origins in production", () => {
    assert.throws(
      () => resolveAllowedOrigins({ NODE_ENV: "production", CORS_ORIGINS: "*" }),
      (error) => {
        assert.equal(error.code, "CORS_WILDCARD_CREDENTIALS_FORBIDDEN");
        assert.doesNotMatch(error.message, /https?:\/\//);
        return true;
      },
    );
  });

  test("rejects the prod alias rather than applying a partial environment policy", () => {
    assert.throws(
      () => resolveAllowedOrigins({
        NODE_ENV: "prod",
        CORS_ORIGINS: "https://siragpt.com",
      }),
      (error) => error.code === "NODE_ENV_INVALID_ALIAS",
    );
  });

  test("ignores empty / whitespace-only entries", () => {
    const result = resolveAllowedOrigins({
      CORS_ORIGINS: "   , https://a.com,, , https://b.com",
    });
    assert.deepEqual(result, ["https://a.com", "https://b.com"]);
  });

  test("merges CODEX_PREVIEW_ORIGIN so generated apps' module fetches pass CORS", () => {
    // A codex preview app fetches @vite/client / main.tsx with Origin equal to
    // the preview origin; without this the strict callback 500s and the app
    // stays blank. The explicit allowlist remains mandatory in production.
    const withList = resolveAllowedOrigins({
      CORS_ORIGINS: "https://app.example.com",
      CODEX_PREVIEW_ORIGIN: "https://preview.example.com/",
    });
    assert.ok(withList.includes("https://preview.example.com"));

    const inProduction = resolveAllowedOrigins({
      NODE_ENV: "production",
      CORS_ORIGINS: "https://siragpt.com",
      CODEX_PREVIEW_ORIGIN: "https://preview.example.com",
    });
    assert.ok(inProduction.includes("https://preview.example.com"));

    // A non-https value is ignored (never widens the allowlist).
    const ignored = resolveAllowedOrigins({
      CORS_ORIGINS: "https://a.com",
      CODEX_PREVIEW_ORIGIN: "not-a-url",
    });
    assert.deepEqual(ignored, ["https://a.com"]);
  });
});

describe("validateAllowedOrigins", () => {
  test("accepts well-formed http/https origins and wildcard", () => {
    const list = ["https://a.com", "http://localhost:3000", "*"];
    assert.deepEqual(validateAllowedOrigins(list), list);
  });

  test("normalizes trailing slashes and deduplicates origins", () => {
    assert.deepEqual(
      validateAllowedOrigins(["https://a.com/", "https://a.com", "https://b.com:443/"]),
      ["https://a.com", "https://b.com"],
    );
  });

  test("throws on garbage non-URL entry", () => {
    assert.throws(
      () => validateAllowedOrigins(["not a url"]),
      /Invalid CORS_ORIGINS entry/
    );
  });

  test("throws on disallowed protocol", () => {
    assert.throws(
      () => validateAllowedOrigins(["ftp://files.example.com"]),
      /only http:\/\/ or https:\/\/ allowed/
    );
  });

  test("throws when origin contains a path", () => {
    assert.throws(
      () => validateAllowedOrigins(["https://a.com/app"]),
      /must be bare origin without path/
    );
  });

  test("throws when origin contains query, hash, or credentials", () => {
    assert.throws(
      () => validateAllowedOrigins(["https://a.com?debug=1"]),
      /without query or hash/
    );
    assert.throws(
      () => validateAllowedOrigins(["https://a.com#fragment"]),
      /without query or hash/
    );
    assert.throws(
      () => validateAllowedOrigins(["https://user:pass@a.com"]),
      /credentials are not allowed/
    );
  });

  test("resolveAllowedOrigins propagates validation error", () => {
    assert.throws(
      () => resolveAllowedOrigins({ CORS_ORIGINS: "https://ok.com, garbage" }),
      /Invalid CORS_ORIGINS entry "garbage"/
    );
  });
});

describe("credentialed browser contract", () => {
  test("only an approved browser can read the three stream recovery headers on the two generation routes", async () => {
    const trusted = "https://workspace.example.test";
    const foreign = "https://other.example.test";
    const app = express();
    app.use(cors(createCredentialedCorsDelegate([trusted])));
    let calls = 0;
    app.use((_req, res) => {
      calls += 1;
      res.set({
        "X-Stream-Id": "synthetic",
        "X-Stream-Cursor": "synthetic:3",
        "X-Stream-Replay": "get",
        "X-Other-Metadata": "hidden",
      }).send("data: [DONE]\n\n");
    });
    app.use((err, _req, res, _next) => res.sendStatus(err.status || 500));

    for (const [method, path] of [["post", "/api/ai/generate"], ["get", "/api/ai/generate/replay?chatId=demo"]]) {
      const accepted = await request(app)[method](path).set("Origin", trusted).expect(200);
      assert.equal(accepted.headers["access-control-allow-origin"], trusted);
      assert.equal(accepted.headers["access-control-allow-credentials"], "true");
      const exposed = (accepted.headers["access-control-expose-headers"] || "").split(",").map(h => h.trim()).sort();
      assert.deepEqual(exposed, ["X-Stream-Cursor", "X-Stream-Id", "X-Stream-Replay"]);
      const rejected = await request(app)[method](path).set("Origin", foreign).expect(403);
      assert.equal(rejected.headers["access-control-allow-origin"], undefined);
      assert.equal(rejected.headers["access-control-allow-credentials"], undefined);
      assert.equal(rejected.headers["access-control-expose-headers"], undefined);
    }
    assert.equal(calls, 2);
    const direct = await request(app).get("/api/ai/generate/replay").expect(200);
    assert.equal(direct.headers["access-control-expose-headers"], undefined);
    const preflight = await request(app).options("/api/ai/generate/replay")
      .set("Origin", trusted)
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "last-event-id")
      .expect(200);
    assert.equal(preflight.headers["access-control-expose-headers"], undefined);
    assert.equal(preflight.headers["access-control-allow-headers"], "last-event-id");
    assert.equal(preflight.headers["access-control-allow-methods"], "GET,HEAD,PUT,PATCH,POST,DELETE");
    assert.equal(calls, 3);
    for (const [method, path] of [["get", "/api/ai/generate"], ["post", "/api/ai/generate/replay"],
      ["get", "/api/ai/generate/replay/extra"], ["get", "/api/chats/demo"]]) {
      const other = await request(app)[method](path).set("Origin", trusted).expect(200);
      assert.equal(other.headers["access-control-expose-headers"], undefined);
    }
  });

  test("reflects only an exact trusted origin and emits credential headers", async () => {
    const app = express();
    app.use(cors(createCredentialedCorsOptions(["https://siragpt.com"])));
    app.options("/mutation", (_req, res) => res.sendStatus(204));
    app.use((_error, _req, res, _next) => res.sendStatus(403));

    const trusted = await request(app)
      .options("/mutation")
      .set("Origin", "https://siragpt.com")
      .set("Access-Control-Request-Method", "POST");
    assert.equal(trusted.headers["access-control-allow-origin"], "https://siragpt.com");
    assert.equal(trusted.headers["access-control-allow-credentials"], "true");
    assert.notEqual(trusted.headers["access-control-allow-origin"], "*");

    const untrusted = await request(app)
      .options("/mutation")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "POST");
    assert.equal(untrusted.headers["access-control-allow-origin"], undefined);
    assert.equal(untrusted.headers["access-control-allow-credentials"], undefined);
  });
});

describe("makeOriginCallback", () => {
  // Helper: turn the (origin, cb) → cb(err, allow) callback into a
  // promise so individual cases are easier to read.
  function decide(callback, origin) {
    return new Promise((resolve) => {
      callback(origin, (err, allow) => resolve({ err, allow }));
    });
  }

  test("allows requests with no Origin header (server-to-server, curl)", async () => {
    const cb = makeOriginCallback(["https://app.example.com"]);
    const { err, allow } = await decide(cb, undefined);
    assert.equal(err, null);
    assert.equal(allow, true);
  });

  test("allows an origin in the allowlist", async () => {
    const cb = makeOriginCallback([
      "https://app.example.com",
      "http://localhost:3000",
    ]);
    const { err, allow } = await decide(cb, "https://app.example.com");
    assert.equal(err, null);
    assert.equal(allow, true);
  });

  test("explicit wildcard allows every browser origin", async () => {
    const cb = makeOriginCallback(["*"]);
    const { err, allow } = await decide(cb, "http://localhost:3000");
    assert.equal(err, null);
    assert.equal(allow, true);
  });

  test("rejects an origin not in the allowlist", async () => {
    const cb = makeOriginCallback(["https://app.example.com"]);
    const { err } = await decide(cb, "https://evil.example.com");
    assert.ok(err instanceof Error);
    assert.match(err.message, /CORS: origin not allowed \(https:\/\/evil\.example\.com\)/);
    // Prod 2026-09-27: as a bare Error this reached the error handler as a
    // 500 and was filed under Admin → Logs → Errores del sistema.
    assert.equal(err.status, 403);
    assert.equal(err.statusCode, 403);
    assert.equal(err.code, 'cors_origin_not_allowed');
    assert.equal(err.expose, true);
  });

  test("a rejected origin answers 403 through the real error handler, never 500", async () => {
    const { globalErrorHandler } = require("../src/middleware/error-handler");
    const app = express();
    app.use(cors(createCredentialedCorsOptions(["https://app.example.com"])));
    app.get("/api/users/settings", (_req, res) => res.json({ ok: true }));
    app.use(globalErrorHandler());
    const res = await request(app).get("/api/users/settings").set("Origin", "http://siragpt.com");
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "cors_origin_not_allowed");
    assert.match(String(res.body.message), /origin not allowed \(http:\/\/siragpt\.com\)/);
  });

  test("empty allowlist rejects every browser request but still allows server-to-server", async () => {
    const cb = makeOriginCallback([]);
    const browserResult = await decide(cb, "https://app.example.com");
    assert.ok(browserResult.err instanceof Error);

    const s2sResult = await decide(cb, undefined);
    assert.equal(s2sResult.err, null);
    assert.equal(s2sResult.allow, true);
  });

  test("Origin matching is exact — http vs https and trailing slashes do not match", async () => {
    const cb = makeOriginCallback(["https://app.example.com"]);
    const httpResult = await decide(cb, "http://app.example.com");
    assert.ok(httpResult.err instanceof Error, "http should not match https");
    const trailingResult = await decide(cb, "https://app.example.com/");
    assert.ok(trailingResult.err instanceof Error, "trailing slash should not match");
  });
});
