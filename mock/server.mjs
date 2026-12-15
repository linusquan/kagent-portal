/**
 * A small stand-in for the kagent controller's HTTP JSON-RPC A2A endpoint.
 *
 * Speaks the shapes in the kagent 1.0 docs: agent card at
 * `/agents/{namespace}/{name}/.well-known/agent-card.json`, and
 * `POST /agents/{namespace}/{name}` with PascalCase methods. Streaming is SSE.
 * Requires `A2A-Version: 1.0`, same as the controller.
 *
 * It does not call a model. `kagent/banana-artist` streams an HTML banana.
 * `kagent/cluster-operator` pauses for tool approval or a question.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const HITL = "https://kagent.dev/extensions/hitl/v1";

const BANANA_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Banana</title>
<style>
  html, body { margin: 0; height: 100%; }
  body {
    display: grid;
    place-items: center;
    background:
      radial-gradient(circle at 50% 40%, #fff8df, #f3e2b0 70%);
    font-family: Georgia, "Iowan Old Style", serif;
    color: #6a4a12;
  }
  figure { margin: 0; text-align: center; }
  svg { width: min(280px, 70vw); height: auto; filter: drop-shadow(0 14px 18px rgba(120, 80, 10, 0.18)); }
  figcaption { margin-top: 8px; font-size: 22px; letter-spacing: 0.01em; }
</style>
</head>
<body>
  <figure>
    <svg viewBox="0 0 240 220" role="img" aria-label="banana">
      <path fill="#ffe14a" stroke="#d9a406" stroke-width="5" stroke-linejoin="round" d="M78 46c22-20 70-24 104-6 30 16 46 52 38 92-8 42-40 74-78 80-28 4-48-14-42-36 5-18 26-24 42-16 30 14 52-6 60-34 8-28-2-58-26-72-28-16-64-6-76 22-8 18-4 36 12 46 14 8 8 22-8 24-22 2-46-16-54-42-8-28 2-58 28-58z"/>
      <path fill="#7da33a" d="M74 52c8-16 2-28-10-30-2 12 0 22 10 30z"/>
      <path fill="#f6f1c8" opacity="0.7" d="M108 78c18 8 28 28 24 48-10-6-16-20-14-34 2-8-2-16-10-14z"/>
    </svg>
    <figcaption id="cap">a banana</figcaption>
  </figure>
  <script>
    document.getElementById("cap").textContent = "a ripe banana";
  </script>
</body>
</html>
`;

const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="22" fill="#ffe14a" stroke="#c48a00" stroke-width="4"/></svg>`;

const AGENTS = {
  "kagent/banana-artist": {
    name: "banana_artist",
    description: "Draws small HTML sketches. Ask it to draw a banana.",
  },
  "kagent/cluster-operator": {
    name: "cluster_operator",
    description: "Pauses for tool approval and for questions before it acts.",
  },
};

function cardFor(key, host) {
  const agent = AGENTS[key];
  const [namespace, name] = key.split("/");
  return {
    name: agent.name,
    description: agent.description,
    supportedInterfaces: [
      {
        url: `${host}/agents/${namespace}/${name}`,
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
      },
    ],
    version: "v1",
    capabilities: {
      streaming: true,
      extensions: [
        {
          uri: HITL,
          description: "Human in the loop for tool approval and ask user",
        },
      ],
    },
    defaultInputModes: ["text"],
    defaultOutputModes: ["text"],
  };
}

function textOf(message) {
  return (message?.parts ?? []).map((part) => part.text ?? "").join("");
}

function hitlOf(message) {
  return message?.metadata?.[HITL];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunk(text, size) {
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts.length ? parts : [""];
}

function rpc(id, result) {
  return { jsonrpc: "2.0", id: id ?? "1", result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {{ sessions: Map<string, { notes: string[] }>, tasks: Map<string, object>, cancelled: Set<string> }} state
 */
async function onRequest(req, res, state) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const cardMatch = url.pathname.match(/^\/agents\/([^/]+)\/([^/]+)\/\.well-known\/agent-card\.json$/);
  const agentMatch = url.pathname.match(/^\/agents\/([^/]+)\/([^/]+)$/);

  if (req.method === "GET" && cardMatch) {
    const key = `${decodeURIComponent(cardMatch[1])}/${decodeURIComponent(cardMatch[2])}`;
    if (!AGENTS[key]) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "agent not found" }));
      return;
    }
    const host = `http://${req.headers.host}`;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(cardFor(key, host)));
    return;
  }

  if (req.method !== "POST" || !agentMatch) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }

  const version = req.headers["a2a-version"];
  if (version !== "1.0") {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        rpcError(null, -32600, 'this version is not supported: requested "0.3", served "1.0"'),
      ),
    );
    return;
  }

  const key = `${decodeURIComponent(agentMatch[1])}/${decodeURIComponent(agentMatch[2])}`;
  if (!AGENTS[key]) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(rpcError(null, -32001, "TaskNotFound")));
    return;
  }

  const raw = await readBody(req);
  let body;
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify(rpcError(null, -32700, "Parse error")));
    return;
  }

  const method = body.method;
  const id = body.id ?? "1";
  const params = body.params ?? {};
  const delay = delayOf(req);

  if (method === "GetTask") {
    const task = state.tasks.get(params.id);
    if (!task) {
      json(res, 200, rpcError(id, -32001, "TaskNotFound"));
      return;
    }
    json(res, 200, rpc(id, task));
    return;
  }

  if (method === "CancelTask") {
    const task = state.tasks.get(params.id);
    if (!task) {
      json(res, 200, rpcError(id, -32001, "TaskNotFound"));
      return;
    }
    state.cancelled.add(params.id);
    task.status = {
      state: "TASK_STATE_CANCELED",
      timestamp: new Date().toISOString(),
    };
    json(res, 200, rpc(id, task));
    return;
  }

  if (method !== "SendMessage" && method !== "SendStreamingMessage") {
    json(res, 200, rpcError(id, -32601, `Method not found: ${method}`));
    return;
  }

  const message = params.message ?? {};
  const plan = planTurn(key, message, state);
  state.tasks.set(plan.taskId, plan.taskShell());

  if (method === "SendMessage") {
    const task = await runPlan(plan, state, delay, null);
    json(res, 200, rpc(id, { task }));
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "A2A-Version": "1.0",
  });
  let closed = false;
  req.on("close", () => {
    closed = true;
  });
  await runPlan(plan, state, delay, (event) => {
    if (closed) return false;
    res.write(`data: ${JSON.stringify(rpc(id, event))}\n\n`);
    return true;
  });
  if (!closed) res.end();
}

function delayOf(req) {
  const header = req.headers["x-mock-delay"];
  if (header === undefined) return 20;
  const value = Number(header);
  return Number.isFinite(value) && value >= 0 ? value : 20;
}

function planTurn(agentKey, message, state) {
  const contextId = message.contextId || crypto.randomUUID();
  const session = state.sessions.get(contextId) ?? { notes: [] };
  state.sessions.set(contextId, session);
  const text = textOf(message);
  session.notes.push(text);
  const hitl = hitlOf(message);
  const taskId = message.taskId || crypto.randomUUID();
  const artifactId = crypto.randomUUID();

  let reply = "";
  let filePart = null;
  let pause = null;

  if (hitl?.type === "tool_approval_response") {
    const approvals = Array.isArray(hitl.approvals) ? hitl.approvals : [];
    const rejected = approvals.filter((item) => item && item.approved === false);
    reply = rejected.length
      ? `Rejected ${rejected.map((item) => item.id).join(", ")}${rejected[0]?.rejection_reason ? `: ${rejected[0].rejection_reason}` : "."}`
      : "Approved. The mock did not run a tool.";
  } else if (hitl?.type === "ask_user_response") {
    const answers = (hitl.answers ?? []).flatMap((item) => item.answer ?? []);
    reply = `Using ${answers.join(", ") || "the answer you sent"}.`;
  } else if (/^\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.test(text.trim())) {
    const skill = text.trim().match(/^\/([A-Za-z0-9][A-Za-z0-9._-]*)/)?.[1];
    reply = `Using skill ${skill}.`;
  } else if (agentKey === "kagent/cluster-operator" && /delete|approve|restart/i.test(text)) {
    pause = {
      hint: "Deleting this file requires approval (delete_file)",
      payload: {
        type: "tool_approval_request",
        hint: "Deleting this file requires approval (delete_file)",
        tools: [
          {
            id: "confirm-1",
            call_id: "call-1",
            name: "delete_file",
            args: { path: "/tmp/obsolete.txt" },
          },
        ],
      },
    };
  } else if (agentKey === "kagent/cluster-operator" && /which|environment|ask/i.test(text)) {
    pause = {
      hint: "Which environment do you mean?",
      payload: {
        type: "ask_user_request",
        id: `adk-${crypto.randomUUID()}`,
        questions: [
          {
            question: "Which environment do you mean?",
            choices: ["development", "staging", "production"],
            multiple: false,
          },
        ],
      },
    };
  } else if (/upload/i.test(text) && /banana/i.test(text)) {
    const written = writeUploadedBanana(agentKey, contextId);
    reply = written
      ? `The upload server replied: saved ${written.relative} (${written.bytes} bytes).`
      : `No artifact root is set, so nothing was saved. Session ${contextId}.`;
  } else if (agentKey === "kagent/banana-artist" && /banana|html|draw|sketch/i.test(text)) {
    reply = `Here is a banana.\n\n\`\`\`html\n${BANANA_HTML}\n\`\`\`\n`;
    if (/png|file|image/i.test(text)) filePart = markFile();
  } else if (/png|file|image/i.test(text)) {
    reply = `Attached a small mark. Still in session ${contextId}.`;
    filePart = markFile();
  } else {
    reply = `Still in session ${contextId}. You said: ${session.notes.join(" | ")}`;
  }

  const taskShell = () => ({
    id: taskId,
    contextId,
    status: { state: "TASK_STATE_SUBMITTED", timestamp: new Date().toISOString() },
    artifacts: [],
    history: [],
  });

  return { contextId, taskId, artifactId, reply, filePart, pause, taskShell };
}

function writeUploadedBanana(agentKey, contextId) {
  const root = process.env.PORTAL_ARTIFACT_ROOT?.trim();
  const agentName = agentKey.split("/")[1];
  if (!root || !agentName || !contextId) return null;
  if ([agentName, contextId].some((part) => part === "." || part === ".." || part.includes("/") || part.includes("\\"))) {
    return null;
  }
  const base = path.resolve(root);
  const dir = path.resolve(base, agentName, contextId);
  const rel = path.relative(base, dir);
  if (!rel || rel.split(path.sep).includes("..") || path.isAbsolute(rel)) return null;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "banana.html");
  fs.writeFileSync(file, BANANA_HTML);
  return {
    relative: `${path.basename(base)}/${agentName}/${contextId}/banana.html`,
    bytes: Buffer.byteLength(BANANA_HTML),
  };
}

function markFile() {
  return {
    raw: Buffer.from(MARK_SVG).toString("base64"),
    filename: "mark.svg",
    mediaType: "image/svg+xml",
  };
}

async function runPlan(plan, state, delay, write) {
  const { contextId, taskId, artifactId, reply, filePart, pause } = plan;
  const events = [];
  events.push({
    task: plan.taskShell(),
  });
  events.push({
    statusUpdate: {
      taskId,
      contextId,
      status: { state: "TASK_STATE_WORKING", timestamp: new Date().toISOString() },
    },
  });

  const artifact = {
    artifactId,
    name: reply.includes("```html") ? "banana.html" : "reply",
    parts: [],
  };

  if (pause) {
    const statusMessage = {
      messageId: crypto.randomUUID(),
      role: "ROLE_AGENT",
      contextId,
      taskId,
      parts: [{ text: pause.hint }],
      extensions: [HITL],
      metadata: { [HITL]: pause.payload },
    };
    events.push({
      statusUpdate: {
        taskId,
        contextId,
        status: {
          state: "TASK_STATE_INPUT_REQUIRED",
          timestamp: new Date().toISOString(),
          message: statusMessage,
        },
      },
    });
  } else {
    const pieces = chunk(reply, 48);
    pieces.forEach((piece, index) => {
      events.push({
        artifactUpdate: {
          taskId,
          contextId,
          append: index > 0,
          lastChunk: index === pieces.length - 1 && !filePart,
          artifact: {
            artifactId,
            name: artifact.name,
            parts: [{ text: piece }],
          },
        },
      });
    });
    if (filePart) {
      events.push({
        artifactUpdate: {
          taskId,
          contextId,
          artifact: {
            artifactId: `${artifactId}-file`,
            name: filePart.filename,
            parts: [filePart],
          },
        },
      });
    }
    events.push({
      statusUpdate: {
        taskId,
        contextId,
        status: { state: "TASK_STATE_COMPLETED", timestamp: new Date().toISOString() },
      },
    });
  }

  let text = "";
  const parts = [];
  for (const event of events) {
    if (state.cancelled.has(taskId)) {
      const canceled = {
        statusUpdate: {
          taskId,
          contextId,
          status: { state: "TASK_STATE_CANCELED", timestamp: new Date().toISOString() },
        },
      };
      if (write && write(canceled) === false) break;
      break;
    }
    if (event.artifactUpdate) {
      for (const part of event.artifactUpdate.artifact.parts) {
        if (typeof part.text === "string") text += part.text;
        else parts.push(part);
      }
    }
    if (write) {
      const ok = write(event);
      if (delay) await sleep(delay);
      if (ok === false) break;
    } else if (delay) {
      await sleep(delay);
    }
  }

  const finalState = state.cancelled.has(taskId)
    ? "TASK_STATE_CANCELED"
    : pause
      ? "TASK_STATE_INPUT_REQUIRED"
      : "TASK_STATE_COMPLETED";
  artifact.parts = [{ text }, ...parts];
  const task = {
    id: taskId,
    contextId,
    status: {
      state: finalState,
      timestamp: new Date().toISOString(),
      ...(pause
        ? {
            message: {
              role: "ROLE_AGENT",
              parts: [{ text: pause.hint }],
              extensions: [HITL],
              metadata: { [HITL]: pause.payload },
            },
          }
        : {}),
    },
    artifacts: text || parts.length ? [artifact] : [],
  };
  state.tasks.set(taskId, task);
  return task;
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createMockServer() {
  const state = {
    sessions: new Map(),
    tasks: new Map(),
    cancelled: new Set(),
  };
  return http.createServer((req, res) => {
    onRequest(req, res, state).catch((error) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      json(res, 500, { error: error instanceof Error ? error.message : "mock failed" });
    });
  });
}

const isDirect = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirect) {
  const port = Number(process.env.MOCK_PORT || 8787);
  const server = createMockServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`mock A2A server at http://127.0.0.1:${port}`);
  });
}
