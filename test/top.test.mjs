import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const viewer = fileURLToPath(new URL("../bin/pi-instances.mjs", import.meta.url));

test("top groups working subagents by process ancestry and hides warm idle workers", async (t) => {
	const config = mkdtempSync(join(tmpdir(), "pi-instances-"));
	const registry = join(config, "instances");
	mkdirSync(registry);
	t.after(() => rmSync(config, { recursive: true, force: true }));

	async function worker() {
		const child = spawn("sleep", ["60"], { stdio: "ignore" });
		t.after(() => child.kill());
		await once(child, "spawn");
		return child.pid;
	}
	const [active, idle, other] = await Promise.all([worker(), worker(), worker()]);
	const now = Date.now();
	function record(pid, label, status, extra = {}) {
		writeFileSync(join(registry, `${pid}.json`), JSON.stringify({
			v: 1, pid, label, status, project: "same-project", startedAt: now, updatedAt: now, ...extra,
		}));
	}
	record(process.pid, "Parent", "waiting");
	record(active, "subagent s10: Existing worker", "working", { lastActivityAt: now + 2 });
	record(idle, "Renamed worker", "waiting", { subagentId: "s11" });
	record(other, "Unrelated working pi", "working");

	function run(args, input = "") {
		const result = spawnSync(process.execPath, [viewer, ...args], {
			env: { ...process.env, PI_CONFIG_DIR: config }, encoding: "utf8", input, timeout: 5000,
		});
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	}

	const initial = run(["top"], "q");
	assert.match(initial, /3 pi · 2 working · 1 waiting/);
	assert.match(initial, /Unrelated working pi[^\n]*\n[^\n]*Parent[^\n]*\n[^\n]*└─ subagent s10: Existing worker/);
	assert.doesNotMatch(initial, /Renamed worker/);
	assert.ok(JSON.parse(run(["--json"])).pi.some((r) => r.pid === idle));

	record(idle, "Renamed worker", "working", { subagentId: "s11", lastActivityAt: now + 1 });
	const resumed = run(["top"], "q");
	assert.match(resumed, /4 pi · 3 working · 1 waiting/);
	assert.match(resumed, /├─ subagent s10: Existing worker[^\n]*\n[^\n]*└─ Renamed worker/);

	rmSync(join(registry, `${process.pid}.json`));
	const noParent = run(["top"], "q");
	assert.match(noParent, /3 pi · 3 working · 0 waiting/);
	assert.match(noParent, /subagent s10: Existing worker/);
	assert.doesNotMatch(noParent, /[├└]─/);
});
