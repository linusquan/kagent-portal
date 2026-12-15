import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createMockServer } from "../mock/server.mjs";
import {
  bytesForSession,
  filesForSession,
  listSessionFiles,
  mediaTypeFor,
  safeSegment,
  sessionArtifactFile,
} from "../src/lib/artifacts.ts";
import { buildSendBody, buildUserMessage, readSseStream } from "../src/lib/a2a.ts";
import { createSession, getSession, saveSession } from "../src/lib/store.ts";

const CONTEXT = "01a278bd-50d8-72a9-b6e2-027aff48fc30";

test("artifact paths stay inside the root", () => {
  const root = "/tmp/portal-artifacts";
  assert.equal(safeSegment(".."), false);
  assert.equal(safeSegment("banana.html"), true);
  assert.equal(safeSegment("foo/bar"), false);
  assert.equal(sessionArtifactFile(root, "..", CONTEXT, "banana.html"), null);
  assert.equal(sessionArtifactFile(root, "sonnet-agent", "..", "banana.html"), null);
  assert.equal(sessionArtifactFile(root, "sonnet-agent", CONTEXT, "../secret.txt"), null);
  assert.equal(sessionArtifactFile(root, "sonnet-agent", CONTEXT, "/etc/passwd"), null);
  assert.equal(sessionArtifactFile(root, "sonnet-agent", CONTEXT, "foo/bar"), null);
  assert.equal(sessionArtifactFile(root, "sonnet-agent", CONTEXT, "..\\secret.txt"), null);

  const file = sessionArtifactFile(root, "sonnet-agent", CONTEXT, "banana.html");
  assert.equal(file, path.resolve(root, "sonnet-agent", CONTEXT, "banana.html"));
  assert.equal(mediaTypeFor("banana.html"), "text/html");
  assert.equal(mediaTypeFor("mark.png"), "image/png");
  assert.equal(mediaTypeFor("notes.bin"), "application/octet-stream");
});

test("listing returns only the session directory and refuses escapes", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "portal-artifacts-"));
  const outsideDir = mkdtempSync(path.join(tmpdir(), "portal-outside-"));
  const data = path.join(root, "portal.json");
  const previousRoot = process.env.PORTAL_ARTIFACT_ROOT;
  const previousData = process.env.PORTAL_DATA;
  process.env.PORTAL_ARTIFACT_ROOT = root;
  process.env.PORTAL_DATA = data;
  try {
    const dir = path.join(root, "sonnet-agent", CONTEXT);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "banana.html"), "<html>banana</html>");
    writeFileSync(path.join(dir, "note.txt"), "hello");
    mkdirSync(path.join(dir, "nested"));
    writeFileSync(path.join(dir, "nested", "hidden.txt"), "nope");
    const outside = path.join(outsideDir, "secret.txt");
    writeFileSync(outside, "secret");
    symlinkSync(outside, path.join(dir, "leak.txt"));
    symlinkSync(path.join(dir, "banana.html"), path.join(dir, "copy.html"));
    mkdirSync(path.join(root, "sonnet-agent", "other-context"), { recursive: true });
    writeFileSync(path.join(root, "sonnet-agent", "other-context", "nope.html"), "other");

    const created = await createSession({
      userId: "ada@lab",
      agent: { namespace: "kagent", name: "sonnet-agent" },
    });
    await saveSession("ada@lab", { ...created, contextId: CONTEXT });

    const owned = await getSession("ada@lab", created.id);
    const files = await filesForSession(owned);
    assert.notEqual(files, "no-session");
    if (files === "no-session") return;
    assert.deepEqual(
      files.map((file) => file.name).sort(),
      ["banana.html", "copy.html", "note.txt"],
    );
    const html = files.find((file) => file.name === "banana.html");
    assert.equal(html?.mediaType, "text/html");
    assert.equal(html?.size, Buffer.byteLength("<html>banana</html>"));
    assert.ok(html && !Number.isNaN(Date.parse(html.mtime)));

    const read = await bytesForSession(owned, "banana.html");
    assert.equal(typeof read, "object");
    if (typeof read === "object") assert.equal(read.bytes.toString(), "<html>banana</html>");

    assert.equal(await bytesForSession(owned, "../secret.txt"), "no-file");
    const copy = await bytesForSession(owned, "copy.html");
    assert.equal(typeof copy, "object");
    if (typeof copy === "object") assert.equal(copy.bytes.toString(), "<html>banana</html>");
    assert.equal(await bytesForSession(owned, "leak.txt"), "no-file");
    assert.equal(await bytesForSession(owned, "nested"), "no-file");
    assert.equal(await bytesForSession(owned, "nope.html"), "no-file");
    assert.equal(await getSession("other@lab", created.id), undefined);
    assert.equal(await filesForSession(await getSession("other@lab", created.id)), "no-session");
    assert.equal(await bytesForSession(await getSession("other@lab", created.id), "banana.html"), "no-session");

    delete process.env.PORTAL_ARTIFACT_ROOT;
    assert.deepEqual(await listSessionFiles("sonnet-agent", CONTEXT), []);
    assert.equal(await bytesForSession(owned, "banana.html"), "no-file");
  } finally {
    if (previousRoot === undefined) delete process.env.PORTAL_ARTIFACT_ROOT;
    else process.env.PORTAL_ARTIFACT_ROOT = previousRoot;
    if (previousData === undefined) delete process.env.PORTAL_DATA;
    else process.env.PORTAL_DATA = previousData;
    rmSync(root, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("mock writes banana.html for an upload prompt and leaves the fence out", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "portal-mock-artifacts-"));
  const previous = process.env.PORTAL_ARTIFACT_ROOT;
  process.env.PORTAL_ARTIFACT_ROOT = root;
  const server = createMockServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  try {
    const message = buildUserMessage({ text: "upload a banana" });
    const response = await fetch(`http://127.0.0.1:${address.port}/agents/kagent/banana-artist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "A2A-Version": "1.0",
        "X-Mock-Delay": "0",
      },
      body: JSON.stringify(buildSendBody(message)),
    });
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const turn = await readSseStream(response.body);
    assert.ok(turn.contextId);
    assert.doesNotMatch(turn.text, /```/);
    assert.match(turn.text, /saved/);
    assert.match(turn.text, new RegExp(turn.contextId!));
    const file = path.join(root, "banana-artist", turn.contextId!, "banana.html");
    const html = readFileSync(file, "utf8");
    assert.match(html, /<svg/i);
    const listed = await listSessionFiles("banana-artist", turn.contextId);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.name, "banana.html");
    assert.equal(listed[0]?.mediaType, "text/html");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    if (previous === undefined) delete process.env.PORTAL_ARTIFACT_ROOT;
    else process.env.PORTAL_ARTIFACT_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
