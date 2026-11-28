import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { prefilterLog } from "../src/phone-llm.js";
import { assertSandboxedPath, SandboxError } from "../src/sandbox.js";
import { countSecrets, scrubText } from "../src/scrubber.js";

describe("Two-Stage Scrubber", () => {
  it("redacts AWS keys, Stripe keys, JWTs, DB URIs, emails, private IPs, and high-entropy secrets", () => {
    // Construct synthetic test fixtures dynamically so static secret scanners don't flag test code
    const fakeAws = "AKIA" + "IOSFODNN7EXAMPLE";
    const fakeStripe = "sk_" + "live_" + "51Nx92kL8mQpR7vT4wYzB3cDeFgHiJkLmNoPqRsTuVwXyZ0123456789";
    const fakeJwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiJ1c2VyLTQ4MjEifQ",
      "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
    ].join(".");

    const sample = [
      `aws=${fakeAws}`,
      `stripe=${fakeStripe}`,
      `jwt=${fakeJwt}`,
      "db=postgres://admin:S3cr3tDbPass2026!@10.0.4.22:5432/orders_prod",
      "email=alice.chen@corp-client.io ip=192.168.14.88",
      "api_key=xK9mP2vQ7rT4wZ8bN1cF5hJ3lD6gS0aE",
    ].join("\n");

    const stage1 = scrubText(sample);
    assert.ok(stage1.totalRedacted >= 7, `Expected >=7 redactions, got ${stage1.totalRedacted}`);

    const remaining = countSecrets(stage1.scrubbed);
    assert.deepEqual(remaining, {}, `Secrets leaked after scrubbing: ${JSON.stringify(remaining)}`);
    assert.ok(!stage1.scrubbed.includes(fakeAws));
    assert.ok(!stage1.scrubbed.includes(fakeStripe));
    assert.ok(!stage1.scrubbed.includes("S3cr3tDbPass2026"));
    assert.ok(!stage1.scrubbed.includes("alice.chen@corp-client.io"));
  });
});

describe("Workspace Sandbox & Denylist", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-mcp-test-"));
  const safeFile = path.join(tmpRoot, "app.ts");
  fs.writeFileSync(safeFile, "export const x = 1;\n");

  it("allows normal files inside workspace root", () => {
    const resolved = assertSandboxedPath("app.ts", tmpRoot);
    assert.equal(resolved.toLowerCase(), fs.realpathSync(safeFile).toLowerCase());
  });

  it("blocks path traversal escaping workspace root", () => {
    assert.throws(() => assertSandboxedPath("../../etc/passwd", tmpRoot), SandboxError);
  });

  it("blocks home-directory and sensitive dot-directories", () => {
    assert.throws(() => assertSandboxedPath("~/.ssh/id_rsa", tmpRoot), SandboxError);
    assert.throws(() => assertSandboxedPath(".ssh/config", tmpRoot), SandboxError);
    assert.throws(() => assertSandboxedPath(".aws/credentials", tmpRoot), SandboxError);
  });

  it("blocks key and certificate extensions inside workspace", () => {
    assert.throws(() => assertSandboxedPath("certs/prod.pem", tmpRoot), SandboxError);
    assert.throws(() => assertSandboxedPath("private.key", tmpRoot), SandboxError);
  });
});

describe("Deterministic Log Pre-filter", () => {
  it("preserves error lines while collapsing routine INFO healthchecks", () => {
    const lines: string[] = [];
    for (let i = 0; i < 200; i++) {
      if (i === 50) lines.push("ERROR [pricing] AssertionError: negative total");
      else if (i === 150) lines.push("ERROR [gateway] HTTP 429 permanent lockout");
      else lines.push(`INFO [http] GET /healthz 200 OK req=${i}`);
    }
    const res = prefilterLog(lines.join("\n"));
    assert.equal(res.totalLines, 200);
    assert.ok(res.collapsedLines >= 190);
    assert.ok(res.filtered.includes("AssertionError: negative total"));
    assert.ok(res.filtered.includes("HTTP 429 permanent lockout"));
  });
});
