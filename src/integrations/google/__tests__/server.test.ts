import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GOOGLE_SCOPES } from "../scopes";

vi.mock("server-only", () => ({}));
vi.mock("@/ai/server/identity", () => ({
  verifyIdToken: async (t: string) =>
    t === "good" ? { uid: "u1", verified: true } : t === "unverified" ? { uid: "u2", verified: false } : null,
}));

const { sealPass, openPass, connectWithCode, renewWithPass, revokePass, passConfigured, PassError, secretAccepted, forgetSecretCheck } =
  await import("../server");
const route = await import("@/app/api/google/route");

const KEY = Buffer.alloc(32, 7).toString("base64url");

/** Google's token and revoke endpoints, as a queue of replies. */
let replies: { status: number; body: unknown }[] = [];
let sent: { url: string; body: URLSearchParams }[] = [];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_CLIENT_ID", "client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "shh");
  vi.stubEnv("GOOGLE_PASS_KEY", KEY);
  replies = [];
  sent = [];
  forgetSecretCheck();
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    sent.push({ url, body: new URLSearchParams(init.body) });
    const r = replies.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const code = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    return e instanceof PassError ? e.code : "other";
  }
  return "none";
};

describe("the sealed Calendar pass", () => {
  it("opens for the account it was sealed for, and hides the token", async () => {
    const pass = await sealPass("refresh-123", "u1");
    expect(pass).not.toContain("refresh-123");
    expect(await openPass(pass, "u1")).toBe("refresh-123");
  });

  it("doesn't open for another account, after tampering, or with another key", async () => {
    const pass = await sealPass("refresh-123", "u1");
    expect(await code(() => openPass(pass, "u2"))).toBe("bad_pass");
    const parts = pass.split(".");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
    expect(await code(() => openPass(parts.join("."), "u1"))).toBe("bad_pass");
    vi.stubEnv("GOOGLE_PASS_KEY", Buffer.alloc(32, 9).toString("base64url"));
    expect(await code(() => openPass(pass, "u1"))).toBe("bad_pass");
  });

  it("is off unless the secret and a 32-byte key are set", async () => {
    expect(passConfigured()).toBe(true);
    vi.stubEnv("GOOGLE_PASS_KEY", Buffer.alloc(16).toString("base64url"));
    expect(passConfigured()).toBe(false);
    expect(await code(() => sealPass("x", "u1"))).toBe("not_set_up");
    vi.stubEnv("GOOGLE_PASS_KEY", KEY);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    expect(passConfigured()).toBe(false);
  });
});

describe("talking to Google", () => {
  it("connect: trades the popup's code and seals the refresh token", async () => {
    replies.push({ status: 200, body: { access_token: "at", expires_in: 3599, refresh_token: "rt", scope: GOOGLE_SCOPES } });
    const r = await connectWithCode("the-code", "u1");
    expect(r.accessToken).toBe("at");
    expect(r.expiresIn).toBe(3599);
    expect(await openPass(r.pass, "u1")).toBe("rt");
    const body = sent[0].body;
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("redirect_uri")).toBe("postmessage");
    expect(body.get("client_secret")).toBe("shh");
  });

  it("connect without a refresh token: ends the approval so the next Connect is a fresh one", async () => {
    replies.push({ status: 200, body: { access_token: "at", scope: GOOGLE_SCOPES } });
    expect(await code(() => connectWithCode("c", "u1"))).toBe("no_refresh");
    expect(sent[1].url).toContain("/revoke");
    expect(sent[1].body.get("token")).toBe("at");
  });

  it("connect with a permission unticked: refused and ended", async () => {
    replies.push({ status: 200, body: { access_token: "at", refresh_token: "rt", scope: GOOGLE_SCOPES.split(" ")[0] } });
    expect(await code(() => connectWithCode("c", "u1"))).toBe("missing_scopes");
    expect(sent[1].url).toContain("/revoke");
  });

  it("renew: a fresh access token from the pass", async () => {
    const pass = await sealPass("rt", "u1");
    replies.push({ status: 200, body: { access_token: "at2", expires_in: 3600 } });
    expect(await renewWithPass(pass, "u1")).toEqual({ accessToken: "at2", expiresIn: 3600 });
    expect(sent[0].body.get("grant_type")).toBe("refresh_token");
    expect(sent[0].body.get("refresh_token")).toBe("rt");
  });

  it("renew after Google ended it (revoked, or the 7-day test limit): expired", async () => {
    const pass = await sealPass("rt", "u1");
    replies.push({ status: 400, body: { error: "invalid_grant" } });
    expect(await code(() => renewWithPass(pass, "u1"))).toBe("expired");
  });

  it("revoke: ends the refresh token at Google", async () => {
    await revokePass(await sealPass("rt", "u1"), "u1");
    expect(sent[0].url).toContain("/revoke");
    expect(sent[0].body.get("token")).toBe("rt");
  });
});

describe("checking the client secret", () => {
  it("Google calls a made-up code a bad code when the secret is right", async () => {
    replies.push({ status: 400, body: { error: "invalid_grant", error_description: "Malformed auth code." } });
    expect(await secretAccepted()).toBe(true);
    expect(sent[0].body.get("client_secret")).toBe("shh");
  });

  it("Google refuses the client when the secret is wrong", async () => {
    replies.push({ status: 401, body: { error: "invalid_client" } });
    expect(await secretAccepted()).toBe(false);
  });

  it("asks Google once per 10 minutes, and again as soon as the secret changes", async () => {
    replies.push({ status: 401, body: { error: "invalid_client" } });
    await secretAccepted();
    expect(await secretAccepted()).toBe(false);
    expect(sent).toHaveLength(1);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "fixed");
    replies.push({ status: 400, body: { error: "invalid_grant" } });
    expect(await secretAccepted()).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("Google unreachable: treated as fine, so a hiccup doesn't switch it off", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(await secretAccepted()).toBe(true);
  });
});

describe("/api/google", () => {
  const post = (body: unknown, token = "good") =>
    route.POST(
      new Request("http://x/api/google", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  it("says whether it's set up", async () => {
    replies.push({ status: 400, body: { error: "invalid_grant" } });
    expect(await (await route.GET()).json()).toEqual({ renew: true });
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    expect(await (await route.GET()).json()).toEqual({ renew: false, problem: "not_set_up" });
    expect((await post({ action: "renew", pass: "x" })).status).toBe(501);
  });

  it("with a secret Google rejects, everyone keeps the hourly click", async () => {
    replies.push({ status: 401, body: { error: "invalid_client", error_description: "Unauthorized" } });
    expect(await (await route.GET()).json()).toEqual({ renew: false, problem: "secret_rejected" });
  });

  it("needs a verified sign-in", async () => {
    expect((await post({ action: "renew", pass: "x" }, "bad")).status).toBe(401);
    expect((await post({ action: "renew", pass: "x" }, "unverified")).status).toBe(403);
  });

  it("won't renew another account's pass", async () => {
    const theirs = await sealPass("rt", "someone-else");
    const res = await post({ action: "renew", pass: theirs });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_pass");
    expect(sent).toHaveLength(0);
  });

  it("renews", async () => {
    replies.push({ status: 200, body: { access_token: "at3", expires_in: 3600 } });
    const res = await post({ action: "renew", pass: await sealPass("rt", "u1") });
    expect(await res.json()).toEqual({ ok: true, accessToken: "at3", expiresIn: 3600 });
  });

  it("refuses unknown actions and missing fields", async () => {
    expect((await post({ action: "steal" })).status).toBe(400);
    expect((await post({ action: "connect" })).status).toBe(400);
  });
});
