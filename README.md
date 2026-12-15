# portal

A small web front end for [kagent](https://kagent.dev) 1.0 agents. It speaks A2A. kagent owns the agent loop, the session, the tools, and the approvals. This app only lists agents, forwards a turn, and draws what comes back.

The chat surface is [assistant-ui](https://www.assistant-ui.com/). The thread is adapted from its `thread` registry component, and the side panel follows the source/preview split in the `examples/with-artifacts` workbench. The runtime is `useExternalStoreRuntime`, so the portal owns the messages and never calls a model.

## Why this kit

Three starting points were checked against the current docs, not the marketing page.

**assistant-ui.** The with-artifacts example already has a side workbench: preview, source, and a sandboxed iframe. That example fills the panel from an AI SDK `render_html` tool. kagent does not emit that tool. It returns text, including ` ```html ` fences, and A2A file parts. The visual pattern is the useful part. The tool loop is not. `useExternalStoreRuntime` is the adapter that keeps the model and the tools on kagent's side. The full registry thread (voice, attachments, branching, tool groups) was left out. The composed thread cites the registry item it came from.

**Vercel chatbot** (`github.com/vercel/chatbot`). The artifacts panel is real, and it is wired to the AI SDK `createDocument` tools, plus auth, a database, and several model providers. Using it would mean deleting most of the product and still writing an A2A adapter. More glue, and the artifact path assumes the app is the agent.

**CopilotKit.** Its A2A path expects a second generative-UI protocol (AG-UI / A2UI) for surfaces. `CopilotSidebar` is not available for A2A. That is a second protocol the portal would have to invent, for agents that already return text and files.

assistant-ui is the one where the artifact panel is a view, and the runtime can be someone else's.

## How it sits

```mermaid
flowchart LR
  browser["Browser"]
  bff["Next.js BFF"]
  store["Session index<br/>JSON file"]
  kagent["kagent controller<br/>or the mock"]

  browser -->|"chat, picker, approvals"| bff
  bff -->|"sessions for this user"| store
  bff -->|"HTTP JSON-RPC + SSE<br/>A2A-Version: 1.0"| kagent
```

The browser never calls kagent. Every upstream request is made by the BFF, with `A2A-Version: 1.0`, the HITL extension header, and `X-User-Id` taken from the identity seam. A browser-supplied `X-User-Id` is ignored.

A new chat omits `contextId`. Later turns send the `contextId` kagent returned. One task id is one turn. The portal stores the transcript itself, because a later `ListTasks` read often comes back without history.

## Run it against the mock

Node 22. From this directory:

```bash
npm install
npm run dev:mock
```

Open http://127.0.0.1:3000. The mock listens on http://127.0.0.1:8787, which is the default `KAGENT_URL`, so it does not collide with a port-forward on 8083.

Two agents are configured:

- `kagent/banana-artist` — "Draw a banana in HTML" returns a fenced HTML document. The side panel renders it in an iframe with `sandbox="allow-scripts"` and nothing else. Preview, code, and download sit on the panel. A message that mentions a file also attaches `mark.svg`.
- `kagent/cluster-operator` — a delete or restart pauses with `tool_approval_request`. "Which environment" pauses with `ask_user_request`. Approve, reject, or pick an answer and the next turn resumes that task.

`npm test` checks stream parsing, the HTML fence extractor, and both of those mock conversations.

## Run it against a cluster

Port-forward the controller, then point the BFF at it. Leave the mock off.

```bash
kubectl port-forward -n kagent svc/kagent-controller 8083:8083
KAGENT_URL=http://127.0.0.1:8083 PORTAL_AGENTS=kagent/your-agent npm run dev
```

The picker shows the name and description from `GET /agents/{namespace}/{name}/.well-known/agent-card.json`. An agent that is not in `PORTAL_AGENTS` can be added in the sidebar. That list is stored next to the sessions, for the signed-in user.

In the lab's insecure auth mode the caller is whoever `X-User-Id` says. The dev login stub writes an httpOnly cookie. The BFF is the only code that turns that cookie into the header. Missing both the cookie and `PORTAL_USER_ID` becomes `dev@localhost`.

## Environment

| Variable | Default | Role |
| --- | --- | --- |
| `KAGENT_URL` | `http://127.0.0.1:8787` | Controller, or the mock |
| `PORTAL_AGENTS` | `kagent/banana-artist,kagent/cluster-operator` | `namespace/name` pairs |
| `PORTAL_USER_ID` | `dev@localhost` | Used until the login stub sets a cookie |
| `PORTAL_DATA` | `./data/portal.json` | Session index. Gitignored |
| `PORTAL_ARTIFACT_ROOT` | unset | Host directory of uploaded files. Off when unset |
| `KUBE_CONTEXT` | current kubeconfig context | Context used to read Agent and AgentTemplate skills. The lab uses `kind-kagent` |
| `PORTAL_SKILLS` | unset | Fallback when the Kubernetes API cannot be reached: `namespace/name=skill\|skill` |
| `MOCK_PORT` | `8787` | Mock only |

See `.env.example`.

## What a turn does

`POST /api/chat` builds an A2A `SendStreamingMessage` and proxies the SSE bytes. Each `data:` line is a JSON-RPC result: `task`, `statusUpdate`, or `artifactUpdate`. Text parts that share an `artifactId` are appended. `TASK_STATE_INPUT_REQUIRED` opens the approval bar.

The bar understands the kagent HITL extension (`https://kagent.dev/extensions/hitl/v1`):

- `tool_approval_request` — one approve or reject per tool. The approval id is the tool's `id`, not `call_id`. The resume message carries `taskId`, `contextId`, the extension, and `tool_approval_response`.
- `ask_user_request` — choices or a free-text answer, sent back as `ask_user_response`.
- A pause with no payload, and `auth-required`, are shown and left as not resumable from here. kagent harnesses do not set `auth-required`. That state belongs to bring-your-own agents.

HTML fences and file parts (`raw` base64 or `url`) render in the side panel. Same-origin is not granted to the iframe.

## Files the agent saves

Some agents never put a fence in the reply. In the sandbox they upload with `wget --post-file` to a receiver on the host, which writes:

`<PORTAL_ARTIFACT_ROOT>/<agent name>/<contextId>/<filename>`

For example, `/Users/liquan/code/agentsandbox/test/sonnet-agent/01a278bd-50d8-72a9-b6e2-027aff48fc30/banana.html`. The folder is the kagent agent name, with no namespace. The directory name is the A2A `contextId` the portal already stores for that session. The reply is only a status line, such as `saved test/sonnet-agent/<contextId>/banana.html`.

Leave `PORTAL_ARTIFACT_ROOT` unset and the portal does not look at the disk. Set it to the same root the receiver uses. After a turn finishes, and again when a session is reopened, the portal lists that one directory. `.html` is loaded as text and shown in the same sandboxed iframe (`sandbox="allow-scripts"` only). Images are shown inline. Every other type is a download. A new file opens the panel on the newest one.

The mock does the same thing when the root is set and the prompt is like "upload a banana". It writes `banana.html` under `<root>/banana-artist/<contextId>/` and does not include an HTML fence:

```bash
PORTAL_ARTIFACT_ROOT=/tmp/portal-artifacts npm run dev:mock
```

This is a lab shortcut. The portal will read any regular file under that root for a session the caller owns. A name has to be a single path segment, and the resolved path has to stay inside the root, so `..` and a symlink that leaves the root are refused. Production should put artifacts in object storage and give the browser a signed URL.

## Skills

An AgentTemplate can attach skills on `spec.skills[]` (`name`, plus a source) and plugins on `spec.plugins[]` (`source`, and `skills` as a list of names). The claude harness runs a skill when the A2A message is the raw text `/banana-report`. The model sees that skill as `kagent-skills:<name>`.

`GET /api/agents/{namespace}/{name}/skills` reads the Agent (`api.kagent.dev/v1alpha3`, plural `agents`) with `@kubernetes/client-node` and the default kubeconfig. `KUBE_CONTEXT` overrides the context. The template plural is `agenttemplates`. `KAGENT_API_GROUP`, `KAGENT_API_VERSION`, `KAGENT_AGENT_PLURAL`, and `KAGENT_TEMPLATE_PLURAL` override those names. The template is `spec.template.inline` when the Agent embeds one, otherwise `spec.template.ref.name` in the same namespace. Names are collected from `spec.skills[].name` and `spec.plugins[].skills[]`. A description on the object is included when one is there. `SKILL.md` is not readable from the portal, so a name alone is enough. A successful read is cached for about 30 seconds. A missing Agent is an empty list. If the API cannot be reached, `PORTAL_SKILLS` is the list:

```bash
PORTAL_SKILLS=kagent/sonnet-agent=banana-report|other,kagent/banana-artist=banana-report npm run dev:mock
```

Typing `/` at the start of the composer opens that agent's skills. Arrow keys move the highlight, Enter fills `/name ` (with the trailing space), and Escape closes the list.

`POST /api/chat` checks a message that starts with `/word` against the same list. An unknown name returns 400 and is not sent to kagent. A known name is forwarded unchanged, so the harness runs the skill itself.

The mock replies `Using skill banana-report.` when it receives `/banana-report`.

## Deliberately not in v0

- OIDC or Entra ID. The identity function is the seam a trusted proxy would replace. The insecure `X-User-Id` mode is the lab default, and the portal is what selects the principal.
- A Teams adapter.
- Scheduled runs. kagent's `ScheduledRunService` is gRPC, and this client speaks HTTP JSON-RPC only.
- Object storage and signed URLs. The lab can read `PORTAL_ARTIFACT_ROOT` instead. Push and callback delivery are also left out.
- Read-only session sharing (`X-Share-Token`).
- gRPC transport.
- Using `ListTasks` as the transcript. The portal keeps its own copy so reopening a chat does not depend on history the controller may omit.
