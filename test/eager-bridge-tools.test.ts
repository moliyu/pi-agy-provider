import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgyPiBridge } from "../lib/bridge.ts";
import {
  createPiToolsAgent,
  EAGER_PI_BRIDGE_TOOLS,
  EAGER_PI_BRIDGE_TOOLS_CONFIG,
  getEagerPiBridgeTools,
  getEagerPiBridgeToolsConfig,
} from "../lib/pi-tools-agent.ts";

test("getEagerPiBridgeTools returns defaults when unconfigured and appends normalized deduplicated extras from settings.json and env", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-eager-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settingsFile = path.join(dir, "settings.json");

  assert.deepEqual(
    getEagerPiBridgeTools({ env: {}, settingsFile }),
    [...EAGER_PI_BRIDGE_TOOLS],
  );
  assert.deepEqual(
    getEagerPiBridgeToolsConfig({ env: {}, settingsFile }),
    EAGER_PI_BRIDGE_TOOLS_CONFIG,
  );

  // Settings file appends bare and pi__-prefixed names, trims whitespace, ignores invalid/empty/duplicate entries.
  await writeFile(
    settingsFile,
    JSON.stringify({
      antigravity: {
        eagerBridgeTools: [
          " ctx_reduce ",
          "pi__ctx_search",
          "read",
          "pi__read",
          "",
          "   ",
          "pi__",
          "pi__   ",
          42,
          null,
          "ctx_reduce",
        ],
      },
    }),
  );

  assert.deepEqual(getEagerPiBridgeTools({ env: {}, settingsFile }), [
    ...EAGER_PI_BRIDGE_TOOLS,
    "pi__ctx_reduce",
    "pi__ctx_search",
  ]);

  // Env var supports comma, semicolon, and whitespace separators and merges with settings.json without duplicates.
  const merged = getEagerPiBridgeTools({
    env: {
      PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS:
        "pi__ctx_search, custom_tool;  pi__another_tool   read pi__ ",
    },
    settingsFile,
  });
  assert.deepEqual(merged, [
    ...EAGER_PI_BRIDGE_TOOLS,
    "pi__ctx_reduce",
    "pi__ctx_search",
    "pi__custom_tool",
    "pi__another_tool",
  ]);

  const config = getEagerPiBridgeToolsConfig({
    env: { PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS: "custom_tool" },
    settingsFile,
  });
  assert.deepEqual(config.pi__ctx_reduce, { eager: true });
  assert.deepEqual(config.pi__custom_tool, { eager: true });
  assert.deepEqual(config.pi__read, { eager: true });

  // Malformed settings.json falls back cleanly to defaults + env.
  await writeFile(settingsFile, "{not-valid-json");
  assert.deepEqual(
    getEagerPiBridgeTools({
      env: { PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS: "ctx_reduce" },
      settingsFile,
    }),
    [...EAGER_PI_BRIDGE_TOOLS, "pi__ctx_reduce"],
  );
});

test("createPiToolsAgent dynamically picks up configured eager bridge tools and invalidates prepare cache", async (t) => {
  const agentRoot = await mkdtemp(path.join(tmpdir(), "agy-eager-agent-"));
  const piAgentDir = await mkdtemp(path.join(tmpdir(), "agy-eager-pi-dir-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevEnv = process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
  t.after(async () => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevEnv === undefined) delete process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
    else process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS = prevEnv;
    await rm(agentRoot, { recursive: true, force: true });
    await rm(piAgentDir, { recursive: true, force: true });
  });

  process.env.PI_CODING_AGENT_DIR = piAgentDir;
  delete process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;

  const agent = createPiToolsAgent(agentRoot);
  const bridgeInfo = {
    serverName: "pi-eager-test",
    url: "http://127.0.0.1:4321/mcp",
    token: "tok-eager",
  };
  await agent.prepare(bridgeInfo);
  const agentFile = path.join(agentRoot, agent.name, "agent.md");
  const initialDef = JSON.parse((await readFile(agentFile, "utf8")).split("---\n")[1]!);
  assert.equal(initialDef.mcpServers[0].tools.pi__ctx_reduce, undefined);

  // Configure via settings.json and env after initial prepare; re-prepare must update agent.md.
  await writeFile(
    path.join(piAgentDir, "settings.json"),
    JSON.stringify({ antigravity: { eagerBridgeTools: ["ctx_reduce"] } }),
  );
  process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS = "pi__env_tool";
  await agent.prepare(bridgeInfo);
  const updatedDef = JSON.parse((await readFile(agentFile, "utf8")).split("---\n")[1]!);
  assert.deepEqual(updatedDef.mcpServers[0].tools.pi__ctx_reduce, { eager: true });
  assert.deepEqual(updatedDef.mcpServers[0].tools.pi__env_tool, { eager: true });
});

test("AgyPiBridge tools/list dynamically marks configured extra eager bridge tools with alwaysLoad", async (t) => {
  const piAgentDir = await mkdtemp(path.join(tmpdir(), "agy-eager-bridge-dir-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevEnv = process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
  t.after(async () => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevEnv === undefined) delete process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
    else process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS = prevEnv;
    await rm(piAgentDir, { recursive: true, force: true });
  });

  process.env.PI_CODING_AGENT_DIR = piAgentDir;
  await writeFile(
    path.join(piAgentDir, "settings.json"),
    JSON.stringify({ antigravity: { eagerBridgeTools: ["ctx_reduce"] } }),
  );
  process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS = "pi__env_tool";

  const bridge = new AgyPiBridge("pi-eager-bridge");
  bridge.setToolSource(() => [
    { name: "read", description: "Read", parameters: { type: "object", properties: {} } },
    { name: "ctx_reduce", description: "Reduce context", parameters: { type: "object", properties: {} } },
    { name: "env_tool", description: "Env tool", parameters: { type: "object", properties: {} } },
    { name: "lazy_tool", description: "Lazy tool", parameters: { type: "object", properties: {} } },
  ]);
  bridge.refreshTools();
  const revWithExtras = bridge.catalogRevision;
  await bridge.start();
  t.after(() => bridge.close());

  const listTools = async () => {
    const resp = await fetch(bridge.url!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(resp.status, 200);
    const body = (await resp.json()) as {
      result: { tools: Array<{ name: string; _meta?: Record<string, unknown> }> };
    };
    return new Map(body.result.tools.map((tool) => [tool.name, tool]));
  };

  const toolsWithExtras = await listTools();
  assert.deepEqual(toolsWithExtras.get("pi__read")?._meta, { "antigravity/alwaysLoad": true });
  assert.deepEqual(toolsWithExtras.get("pi__ctx_reduce")?._meta, { "antigravity/alwaysLoad": true });
  assert.deepEqual(toolsWithExtras.get("pi__env_tool")?._meta, { "antigravity/alwaysLoad": true });
  assert.equal(toolsWithExtras.get("pi__lazy_tool")?._meta, undefined);

  // Removing the env override updates catalog revision and flips pi__env_tool back to lazy.
  delete process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
  assert.equal(bridge.refreshTools(), true);
  assert.equal(bridge.catalogRevision, revWithExtras + 1);
  const toolsAfterDrop = await listTools();
  assert.deepEqual(toolsAfterDrop.get("pi__ctx_reduce")?._meta, { "antigravity/alwaysLoad": true });
  assert.equal(toolsAfterDrop.get("pi__env_tool")?._meta, undefined);
});

test("AgyPiBridge avoids synchronous settings.json reads on hot-path refreshes and updates catalog on refreshEagerTools", async (t) => {
  const piAgentDir = await mkdtemp(path.join(tmpdir(), "agy-eager-cache-dir-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevEnv = process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
  t.after(async () => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevEnv === undefined) delete process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
    else process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS = prevEnv;
    await rm(piAgentDir, { recursive: true, force: true });
  });

  process.env.PI_CODING_AGENT_DIR = piAgentDir;
  delete process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS;
  const settingsFile = path.join(piAgentDir, "settings.json");
  await writeFile(
    settingsFile,
    JSON.stringify({ antigravity: { eagerBridgeTools: ["ctx_reduce"] } }),
  );

  const bridge = new AgyPiBridge("pi-eager-cache-bridge");
  bridge.setToolSource(() => [
    { name: "read", description: "Read", parameters: { type: "object", properties: {} } },
    { name: "ctx_reduce", description: "Reduce", parameters: { type: "object", properties: {} } },
    { name: "ctx_search", description: "Search", parameters: { type: "object", properties: {} } },
    { name: "env_tool", description: "Env", parameters: { type: "object", properties: {} } },
  ]);

  await bridge.refreshEagerTools();
  bridge.refreshTools();
  const revInitial = bridge.catalogRevision;
  const catalogByName = () => new Map(bridge.getToolCatalog().map((tool) => [tool.name, tool]));

  assert.deepEqual(catalogByName().get("pi__ctx_reduce")?._meta, { "antigravity/alwaysLoad": true });
  assert.equal(catalogByName().get("pi__ctx_search")?._meta, undefined);

  // Overwriting settings.json on disk must not be re-read synchronously by hot-path refreshTools().
  await writeFile(
    settingsFile,
    JSON.stringify({ antigravity: { eagerBridgeTools: ["ctx_search"] } }),
  );
  assert.equal(bridge.refreshTools(), false);
  assert.equal(bridge.catalogRevision, revInitial);
  assert.deepEqual(catalogByName().get("pi__ctx_reduce")?._meta, { "antigravity/alwaysLoad": true });
  assert.equal(catalogByName().get("pi__ctx_search")?._meta, undefined);

  // In-memory env overrides still take effect on refreshTools() without disk I/O.
  process.env.PI_ANTIGRAVITY_EAGER_BRIDGE_TOOLS = "env_tool";
  assert.equal(bridge.refreshTools(), true);
  assert.equal(bridge.catalogRevision, revInitial + 1);
  assert.deepEqual(catalogByName().get("pi__env_tool")?._meta, { "antigravity/alwaysLoad": true });

  // Async refreshEagerTools() picks up the updated settings.json and bumps catalogRevision.
  assert.equal(await bridge.refreshEagerTools(), true);
  assert.equal(bridge.catalogRevision, revInitial + 2);
  assert.equal(catalogByName().get("pi__ctx_reduce")?._meta, undefined);
  assert.deepEqual(catalogByName().get("pi__ctx_search")?._meta, { "antigravity/alwaysLoad": true });
  assert.deepEqual(catalogByName().get("pi__env_tool")?._meta, { "antigravity/alwaysLoad": true });
});
