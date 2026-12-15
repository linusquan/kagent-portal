import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createMockServer } from "../mock/server.mjs";
import {
  buildSendBody,
  buildUserMessage,
  consumeSse,
  emptyTurn,
  extractHtmlArtifacts,
  fileArtifactsFromParts,
  readHitlRequest,
  readSseStream,
  snapshotTurn,
  type JsonRpcResponse,
} from "../src/lib/a2a.ts";

function frame(result: unknown): string {
  const message: JsonRpcResponse = { jsonrpc: "2.0", id: "1", result: result as JsonRpcResponse["result"] };
  return `data: ${JSON.stringify(message)}\n\n`;
}

test("stream parser appends artifact chunks and keeps contextId", () => {
  const sse = [
    frame({
      task: {
        id: "t1",
        contextId: "c1",
        status: { state: "TASK_STATE_SUBMITTED" },
      },
    }),
    frame({
      statusUpdate: {
        taskId: "t1",
        contextId: "c1",
        status: { state: "TASK_STATE_WORKING" },
      },
    }),
    frame({
      artifactUpdate: {
        taskId: "t1",
        contextId: "c1",
        artifact: { artifactId: "a1", parts: [{ text: "Hel" }] },
      },
    }),
    // Split this frame across two reads. Same artifactId, no append flag:
    // kagent says a client appends chunks that share an artifactId.
    `data: ${JSON.stringify({
      jsonrpc: "2.0",
      id: "1",
      result: {
        artifactUpdate: {
          taskId: "t1",
          contextId: "c1",
          artifact: { artifactId: "a1", parts: [{ text: "lo" }] },
        },
      },
    })}\n\n`,
    frame({
      artifactUpdate: {
        taskId: "t1",
        contextId: "c1",
        append: true,
        lastChunk: true,
        artifact: {
          artifactId: "a1",
          parts: [
            { text: " " },
            {
              raw: Buffer.from("hi").toString("base64"),
              filename: "note.txt",
              mediaType: "text/plain",
            },
          ],
        },
      },
    }),
    frame({
      statusUpdate: {
        taskId: "t1",
        contextId: "c1",
        status: { state: "TASK_STATE_COMPLETED" },
      },
    }),
  ].join("");

  const cut = Math.floor(sse.length * 0.37);
  let turn = emptyTurn();
  let rest = "";
  for (const piece of [sse.slice(0, cut), sse.slice(cut)]) {
    const consumed = consumeSse(turn, rest + piece);
    turn = consumed.turn;
    rest = consumed.rest;
  }
  const snap = snapshotTurn(turn);
  assert.equal(rest, "");
  assert.equal(snap.contextId, "c1");
  assert.equal(snap.taskId, "t1");
  assert.equal(snap.state, "completed");
  assert.equal(snap.text, "Hello ");
  const files = fileArtifactsFromParts(snap.parts);
  assert.equal(files.length, 1);
  assert.equal(files[0]?.filename, "note.txt");
  assert.equal(files[0]?.source, "raw");
  assert.match(files[0]?.href ?? "", /^data:text\/plain;base64,/);
});

test("html fence extraction keeps a partial fence while it streams", () => {
  const partial = extractHtmlArtifacts("Sure.\n\n```html\n<h1>Ban");
  assert.equal(partial.length, 1);
  assert.equal(partial[0]?.partial, true);
  assert.equal(partial[0]?.html, "<h1>Ban");

  const closed = extractHtmlArtifacts('```html\n<title>Banana</title>\n<p>hi</p>\n```');
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.partial, false);
  assert.equal(closed[0]?.title, "Banana");
  assert.match(closed[0]?.html ?? "", /<p>hi<\/p>/);
});

test("hitl request reader accepts a tool approval payload", () => {
  const request = readHitlRequest({
    extensions: ["https://kagent.dev/extensions/hitl/v1"],
    metadata: {
      "https://kagent.dev/extensions/hitl/v1": {
        type: "tool_approval_request",
        tools: [{ id: "confirm-1", call_id: "call-1", name: "delete_file", args: { path: "/tmp/x" } }],
      },
    },
  });
  assert.equal(request?.type, "tool_approval_request");
  if (request?.type === "tool_approval_request") {
    assert.equal(request.tools[0]?.name, "delete_file");
  }
});

async function withMock(fn: (base: string) => Promise<void>) {
  const server = createMockServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function streamMessage(
  base: string,
  agent: string,
  input: { text: string; contextId?: string; taskId?: string; hitl?: Record<string, unknown> },
) {
  const message = buildUserMessage({
    text: input.text,
    contextId: input.contextId,
    taskId: input.taskId,
    hitl: input.hitl as never,
  });
  const response = await fetch(`${base}/agents/${agent}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "A2A-Version": "1.0",
      "A2A-Extensions": "https://kagent.dev/extensions/hitl/v1",
      "X-User-Id": "dev@localhost",
      "X-Mock-Delay": "0",
    },
    body: JSON.stringify(buildSendBody(message)),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.ok(response.body);
  return readSseStream(response.body);
}

test("mock keeps contextId across turns and streams an html banana", async () => {
  await withMock(async (base) => {
    const card = await fetch(`${base}/agents/kagent/banana-artist/.well-known/agent-card.json`);
    assert.equal(card.status, 200);
    const body = (await card.json()) as { name: string; description: string };
    assert.equal(body.name, "banana_artist");
    assert.match(body.description, /banana/i);

    const first = await streamMessage(base, "kagent/banana-artist", { text: "hello there" });
    assert.ok(first.contextId);
    assert.match(first.text, new RegExp(first.contextId!));
    assert.equal(first.state, "completed");

    const second = await streamMessage(base, "kagent/banana-artist", {
      text: "and again",
      contextId: first.contextId,
    });
    assert.equal(second.contextId, first.contextId);
    assert.match(second.text, /hello there/);
    assert.match(second.text, /and again/);

    const banana = await streamMessage(base, "kagent/banana-artist", {
      text: "draw a banana in html",
      contextId: first.contextId,
    });
    assert.equal(banana.contextId, first.contextId);
    const html = extractHtmlArtifacts(banana.text);
    assert.equal(html.length, 1);
    assert.equal(html[0]?.partial, false);
    assert.match(html[0]?.html ?? "", /banana/i);
    assert.match(html[0]?.html ?? "", /<svg/i);

    const missing = await fetch(`${base}/agents/kagent/banana-artist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildSendBody(buildUserMessage({ text: "no version header" }))),
    });
    assert.equal(missing.status, 400);
  });
});

test("mock pauses for approval and resumes on the same task", async () => {
  await withMock(async (base) => {
    const paused = await streamMessage(base, "kagent/cluster-operator", {
      text: "Delete the obsolete file",
    });
    assert.equal(paused.state, "input-required");
    assert.equal(paused.hitl?.type, "tool_approval_request");
    assert.ok(paused.contextId);
    assert.ok(paused.taskId);

    const resumed = await streamMessage(base, "kagent/cluster-operator", {
      text: "Approved",
      contextId: paused.contextId,
      taskId: paused.taskId,
      hitl: {
        type: "tool_approval_response",
        approvals: [{ id: "confirm-1", approved: true }],
      },
    });
    assert.equal(resumed.contextId, paused.contextId);
    assert.equal(resumed.state, "completed");
    assert.match(resumed.text, /Approved/);
  });
});
