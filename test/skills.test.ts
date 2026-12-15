import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createMockServer } from "../mock/server.mjs";
import { buildSendBody, buildUserMessage, extractHtmlArtifacts, readSseStream } from "../src/lib/a2a.ts";
import {
  cachedSkills,
  clearSkillCache,
  inlineTemplate,
  parsePortalSkills,
  portalSkillsFor,
  skillsFromTemplate,
  slashCommand,
  slashPrefix,
  templateRefName,
  unknownSkillError,
} from "../src/lib/skills.ts";

const template = {
  skills: [
    { name: "banana-report", description: "Write the banana report", source: { oci: "oci://example/banana" } },
    { name: "  " },
  ],
  plugins: [
    { source: { oci: "oci://example/plugin" }, skills: ["other", "banana-report", { name: "dotted.name" }] },
  ],
};

test("template skills and plugin skills are collected once", () => {
  assert.deepEqual(skillsFromTemplate(template), [
    { name: "banana-report", description: "Write the banana report" },
    { name: "other" },
    { name: "dotted.name" },
  ]);
});

test("an Agent uses an inline template, otherwise spec.template.ref.name", () => {
  const inline = {
    spec: { template: { inline: template } },
  };
  assert.equal(templateRefName(inline), null);
  assert.equal(skillsFromTemplate(inlineTemplate(inline)).length, 3);

  const byRef = { spec: { template: { ref: { name: "sonnet" } } } };
  assert.equal(templateRefName(byRef), "sonnet");
  assert.equal(templateRefName({ spec: { template: { ref: "plain-name" } } }), "plain-name");
});

test("PORTAL_SKILLS is namespace/name=skill|skill", () => {
  const raw = "kagent/sonnet-agent=banana-report|other, kagent/banana-artist=banana-report";
  const parsed = parsePortalSkills(raw);
  assert.deepEqual(
    [...parsed.keys()],
    ["kagent/sonnet-agent", "kagent/banana-artist"],
  );
  assert.deepEqual(portalSkillsFor("kagent", "sonnet-agent", raw).map((skill) => skill.name), [
    "banana-report",
    "other",
  ]);
  assert.deepEqual(portalSkillsFor("missing", "agent", raw), []);
});

test("slash commands are a leading /word, and the menu stays open only before a space", () => {
  assert.equal(slashCommand("/banana-report"), "banana-report");
  assert.equal(slashCommand("  /banana-report do the thing"), "banana-report");
  assert.equal(slashCommand("hello /banana-report"), null);
  assert.equal(slashCommand("/foo!"), null);
  assert.equal(slashCommand("/"), null);

  assert.equal(slashPrefix("/"), "");
  assert.equal(slashPrefix("/ban"), "ban");
  assert.equal(slashPrefix("/banana-report "), null);
  assert.equal(slashPrefix("/banana-report\nmore"), null);
});

test("an unknown /word is rejected and a known one is forwarded", () => {
  const skills = [{ name: "banana-report" }];
  assert.equal(unknownSkillError("draw a banana", skills, "kagent/sonnet-agent"), null);
  assert.equal(unknownSkillError("/banana-report please", skills, "kagent/sonnet-agent"), null);
  assert.equal(
    unknownSkillError("/other", skills, "kagent/sonnet-agent"),
    "/other is not a skill on kagent/sonnet-agent.",
  );
});

test("kube results are cached and a failed API falls back to PORTAL_SKILLS", async () => {
  const previous = process.env.PORTAL_SKILLS;
  process.env.PORTAL_SKILLS = "kagent/sonnet-agent=banana-report|other";
  clearSkillCache();
  try {
    let calls = 0;
    const agent = { namespace: "kagent", name: "cached" };
    const load = async () => {
      calls += 1;
      return [{ name: "from-kube" }];
    };
    assert.deepEqual(await cachedSkills(agent, load), [{ name: "from-kube" }]);
    assert.deepEqual(await cachedSkills(agent, load), [{ name: "from-kube" }]);
    assert.equal(calls, 1);

    clearSkillCache();
    const missing = Object.assign(new Error("not found"), { code: 404 });
    const empty = await cachedSkills({ namespace: "kagent", name: "sonnet-agent" }, async () => {
      throw missing;
    });
    assert.deepEqual(empty, []);

    clearSkillCache();
    const fallback = await cachedSkills({ namespace: "kagent", name: "sonnet-agent" }, async () => {
      throw new Error("no kubeconfig");
    });
    assert.deepEqual(
      fallback.map((skill) => skill.name),
      ["banana-report", "other"],
    );
  } finally {
    if (previous === undefined) delete process.env.PORTAL_SKILLS;
    else process.env.PORTAL_SKILLS = previous;
    clearSkillCache();
  }
});

test("the mock mentions the skill named by /name", async () => {
  const server = createMockServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  try {
    const message = buildUserMessage({ text: "/banana-report" });
    const response = await fetch(`http://127.0.0.1:${address.port}/agents/kagent/banana-artist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "A2A-Version": "1.0",
        "X-User-Id": "dev@localhost",
        "X-Mock-Delay": "0",
      },
      body: JSON.stringify(buildSendBody(message)),
    });
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const turn = await readSseStream(response.body);
    assert.match(turn.text, /Using skill banana-report/);
    assert.equal(extractHtmlArtifacts(turn.text).length, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
