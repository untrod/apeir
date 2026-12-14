/** Actual CLI/HTTP/Chromium integration; explicit model-disabled scope, no native claim. */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { createHash } from "node:crypto";

const token = "APEIR_FAKE_ONLY_STUDIO_BROWSER_9342";
const producers: ChildProcess[] = [];
const runtimes: Array<{ process: ChildProcess; directory: string; url: string }> = [];

test("Automation creates a real Cron Workflow, consumes one wall-clock occurrence and restores the original run after host restart", async ({ page }, info) => {
  // This bound includes one real calendar minute. Existing startup/HTTP
  // deadlines remain unchanged; no fake clock or replacement executor is used.
  test.setTimeout(100000);
  const directory = await mkdtemp(join(tmpdir(), "apeir-automation-browser-"));
  const selected = await port();
  const url = `http://127.0.0.1:${selected}`;
  const environment = { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: directory, NOUS_API_TOKEN: token, PYTHONPATH: resolve("..") };
  const python = globalThis.process.env.APEIR_TEST_PYTHON || "python";
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  async function cli(args: string[]) {
    const child = spawn(python, ["-m", "nous_runtime.cli.main", "--no-intelligence", ...args], { cwd: directory, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    producers.push(child); let stdout = "", stderr = "";
    child.stdout?.on("data", chunk => { stdout += String(chunk); }); child.stderr?.on("data", chunk => { stderr += String(chunk); });
    expect(await new Promise<number | null>((done, reject) => { child.once("exit", done); child.once("error", reject); }), stderr).toBe(0);
    return JSON.parse(stdout);
  }
  await cli(["workflow", "register", resolve("../examples/hello_workflow/workflow.json"), "--json"]);
  async function host() {
    const child = spawn(python, [resolve("e2e/automation_host.py"), "--workspace", directory, "--port", String(selected)], { cwd: directory, env: environment, stdio: "ignore" });
    const runtime = { process: child, directory, url }; runtimes.push(runtime);
    await expect.poll(async () => {
      if (child.exitCode !== null) throw new Error("Owned fake-IdP HTTP host exited before readiness");
      try { return (await fetch(url + "/api/v1/status", { headers: { Authorization: `Bearer ${token}` } })).ok; } catch { return false; }
    }, { timeout: 10000 }).toBe(true);
    return runtime;
  }
  const originalHost = await host();
  const verifier = "fake-automation-browser-pkce-" + "x".repeat(64);
  const challenge = await page.request.post(url + "/api/v1/control/human/challenge", { headers: { Authorization: `Bearer ${token}` }, data: { code_challenge: createHash("sha256").update(verifier).digest("base64url") } });
  const challengeBody = await challenge.json(); expect(challengeBody.ok).toBe(true);
  const nonce = new URL(challengeBody.data.authorization_url).searchParams.get("nonce");
  const login = await page.request.post(url + "/api/v1/control/human/session", { headers: { Authorization: `Bearer ${token}` }, data: { challenge_id: challengeBody.data.challenge_id, code: `fake-automation-code:${nonce}`, code_verifier: verifier } });
  expect((await login.json()).ok).toBe(true);
  await page.addInitScript(({ url, token }) => { sessionStorage.setItem("nous_server_url", url); sessionStorage.setItem("nous_server_token", token); }, { url, token });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("Operations Console");
  await page.getByRole("button", { name: "Operations Console", exact: true }).click();
  const console = page.getByRole("main", { name: "Operations console" });
  await console.getByRole("combobox", { name: "Workspace resources" }).selectOption("automations");
  const automation = page.getByLabel("Automation inspector");
  await expect(automation.getByRole("button", { name: "Create simulated Automation" })).toBeEnabled();
  await automation.getByLabel("Automation source").selectOption("workflow");
  await automation.getByLabel("Registered Workflow", { exact: true }).selectOption({ label: "example.workflow@1.0.0" });
  await automation.getByLabel("Automation trigger").selectOption("cron");
  await automation.getByLabel("UTC Cron expression").fill("* * * * *");
  await automation.getByRole("button", { name: "Create Workflow schedule" }).click();
  await expect(automation.getByRole("button", { name: "Check due occurrence" })).toBeEnabled();
  const configured = await cli(["automation", "list", "--workflow"]);
  expect(configured).toHaveLength(1); const id = configured[0].id;
  expect((await cli(["automation", "history", id, "--workflow"])).history).toEqual([]);
  const timer = spawn(python, ["-m", "nous_runtime.cli.main", "--no-intelligence", "automation", "watch", "--workflow", "--interval", "1", "--ticks", "70"], { cwd: directory, env: environment, stdio: ["ignore", "pipe", "pipe"] });
  let timerOutput = "";
  for (const stream of [timer.stdout, timer.stderr]) stream?.on("data", chunk => { timerOutput = (timerOutput + String(chunk)).slice(-256 * 1024); });
  producers.push(timer);
  const readHistory = async () => {
    const result = await page.request.get(`${url}/api/v1/automations/${id}/history`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await result.json(); expect(body.ok).toBe(true); return body.data.history;
  };
  await expect.poll(async () => (await readHistory()).some((run: { state: string }) => run.state === "completed"), { timeout: 65000, intervals: [500] }).toBe(true);
  timer.kill("SIGINT");
  await new Promise<void>(done => timer.exitCode !== null || timer.signalCode !== null ? done() : timer.once("exit", () => done()));
  const history = await readHistory(); expect(history).toHaveLength(1);
  await info.attach("original-timer-output", { body: timerOutput, contentType: "text/plain" });
  expect((await cli(["automation", "watch", "--workflow", "--ticks", "1"])).runs).toEqual([]);
  expect(history[0].outputs.hello.value).toBe("Hello from APEIR");
  expect(history[0].simulated).toBe(false); expect(history[0].kernel_traversed).toBe(false);
  await automation.getByRole("button", { name: "Refresh Automation history" }).click();
  await expect(automation.getByLabel(`Automation run ${history[0].run_id}`)).toBeVisible();
  await automation.screenshot({ path: info.outputPath("automation-cron-source-browser.png") });
  const stopped = new Promise<void>(done => originalHost.process.once("exit", () => done())); originalHost.process.kill("SIGTERM"); await stopped;
  await host();
  await page.reload();
  await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  await expect(automation.getByLabel(`Automation run ${history[0].run_id}`)).toBeVisible();
  expect((await readHistory())[0].run_id).toBe(history[0].run_id);
  await info.attach("automation-acceptance-scope", { body: JSON.stringify({ real_wall_clock: true, real_workflow: true, original_run: history[0].run_id, fake_oidc: true, model_calls: 0, physical_effects: 0, native_installation: false }), contentType: "application/json" });
  expect(errors).toEqual([]);
});

test("extension library installs a real tool document without granting it execution authority", async ({ page }, info) => {
  await open(page);
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("Extensions");
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  const library = page.getByRole("region", { name: "Extensions", exact: true });
  await library.getByLabel("Type", { exact: true }).selectOption("tools");
  await library.getByRole("tab", { name: "Discover", exact: true }).click();
  const manager = library.getByRole("region", { name: "Tool Extensions", exact: true });
  const path = join(runtimes[0].directory, "reviewed-api.json");
  await writeFile(path, JSON.stringify({ openapi: "3.1.0", info: { title: "Readonly Reference", version: "1.0.0" }, servers: [{ url: "https://reference.example.invalid" }], paths: { "/status": { get: { operationId: "readStatus" } } } }));
  await manager.getByLabel("Import tool extension", { exact: true }).setInputFiles(path);
  await expect(manager.getByRole("button", { name: "Request install", exact: true })).toBeVisible();
  async function approve(button: string) {
    if (button === "Uninstall") page.once("dialog", dialog => void dialog.accept());
    await manager.getByRole("button", { name: button, exact: true }).click();
    const pending = manager.getByRole("status").filter({ hasText: "NOUS_APPROVAL_REQUIRED" });
    await expect(pending).toBeVisible();
    const request = (await pending.textContent())?.match(/"approval_request_id":"([A-Za-z0-9_-]+)"/)?.[1]; expect(request).toBeTruthy();
    const child = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "approval", "approve", request!], { cwd: runtimes[0].directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: runtimes[0].directory }, stdio: "ignore" });
    producers.push(child);
    expect(await new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); })).toBe(0);
    if (button === "Uninstall") page.once("dialog", dialog => void dialog.accept());
    await manager.getByRole("button", { name: button, exact: true }).click();
    await expect(manager.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  }
  await approve("Request install");
  await expect(library.getByRole("tab", { name: "Installed", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(manager.getByText("Kernel authorization required", { exact: true })).toBeVisible();
  await expect(manager.getByText("Disabled for tasks", { exact: true })).toBeVisible();
  await approve("Enable for tasks");
  await expect(manager.getByText("Enabled for tasks", { exact: true })).toBeVisible();
  await expect(manager.getByText("Kernel authorization required", { exact: true })).toBeVisible();
  const result = await fetch(`${runtimes[0].url}/api/v1/studio/extensions`, { headers: { Authorization: `Bearer ${token}` } });
  const record = (await result.json()).data.tool_extensions.records[0];
  expect(record.authority).toBe("none"); expect(record.tools).toEqual([{ name: "readStatus", protocol: "openapi" }]);
  const forged = await fetch(`${runtimes[0].url}/api/v1/studio/extensions/tools/configure`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ extension_id: record.extension_id, enabled: "true", expected_digest: record.digest, expected_version: record.version }) });
  expect((await forged.json()).ok).toBe(false);
  await page.screenshot({ path: info.outputPath("extensions-library-source.png") });
  await approve("Disable for tasks");
  await expect(manager.getByText("Disabled for tasks", { exact: true })).toBeVisible();
  await approve("Uninstall");
  await expect(manager.getByText("Nothing installed here yet", { exact: true })).toBeVisible();
  await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  await page.locator(".flexlayout__tab_button").filter({ hasText: "Extensions" }).first().click();
  await library.getByLabel("Type", { exact: true }).selectOption("tools");
  await expect(manager.getByText("Nothing installed here yet", { exact: true })).toBeVisible();
});

async function workReviewHost(page: Page, mode: "--decision-recovery" | "--file-review") {
  const directory = await mkdtemp(join(tmpdir(), "apeir-decision-browser-"));
  const selected = await port();
  const url = `http://127.0.0.1:${selected}`;
  async function host() {
    const child = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", [resolve("e2e/automation_host.py"), "--workspace", directory, "--port", String(selected), mode], {
      cwd: directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: directory, NOUS_API_TOKEN: token, NOUS_NO_INTELLIGENCE: "1" }, stdio: "ignore",
    });
    const runtime = { process: child, directory, url }; runtimes.push(runtime);
    await expect.poll(async () => {
      if (child.exitCode !== null) throw new Error("Owned decision fixture exited before readiness");
      try { return (await fetch(url + "/api/v1/status", { headers: { Authorization: `Bearer ${token}` } })).ok; } catch { return false; }
    }, { timeout: 10000 }).toBe(true);
    return child;
  }
  async function login() {
    const verifier = "fake-decision-browser-pkce-" + "x".repeat(64);
    const challenge = await page.request.post(url + "/api/v1/control/human/challenge", { headers: { Authorization: `Bearer ${token}` }, data: { code_challenge: createHash("sha256").update(verifier).digest("base64url") } });
    const body = await challenge.json(); expect(body.ok).toBe(true);
    const nonce = new URL(body.data.authorization_url).searchParams.get("nonce");
    const response = await page.request.post(url + "/api/v1/control/human/session", { headers: { Authorization: `Bearer ${token}` }, data: { challenge_id: body.data.challenge_id, code: `fake-automation-code:${nonce}`, code_verifier: verifier } });
    expect((await response.json()).ok).toBe(true);
  }
  async function mutate(path: string, body: Record<string, unknown>) {
    const response = await page.request.post(url + "/api/v1/control/human/nonce", { headers: { Authorization: `Bearer ${token}` }, data: { method: "POST", path, body } });
    const nonce = await response.json(); expect(nonce.ok).toBe(true);
    return page.request.post(url + path, { headers: { Authorization: `Bearer ${token}`, "X-Control-Nonce": nonce.data.nonce }, data: body });
  }
  return { directory, url, host, login, mutate };
}

test("Rejected model decisions remain recoverable across restart and the GUI resumes the original Work after independent human approval", async ({ page }, info) => {
  const { url, host, login, mutate } = await workReviewHost(page, "--decision-recovery");
  const first = await host();
  await login();
  const objective = "Explain a bounded concept for the recovery check";
  const input = { objective, preferred_model: "fixture/recovery-model", read_only: true, idempotency_key: "decision-browser-original" };
  const submit = () => fetch(url + "/api/v1/work", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(input) }).then(response => response.json());
  const proposed = await submit();
  expect(proposed.error.code).toBe("NOUS_APPROVAL_REQUIRED");
  const approved = await (await mutate(`/api/v1/approvals/${proposed.error.details.approval_request_id}/approve`, {})).json();
  expect(approved.ok, JSON.stringify(approved)).toBe(true);
  const admitted = await submit(); expect(admitted.ok, JSON.stringify(admitted)).toBe(true);
  const id = admitted.data.work.run_id;
  async function original() {
    const result = await page.request.get(`${url}/api/v1/work/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await result.json(); expect(body.ok).toBe(true); return body.data;
  }
  await expect.poll(async () => (await original()).work.state).toBe("WAITING_USER");
  const before = await original();
  expect(before.events.filter((event: { event_type: string }) => event.event_type === "work.model.invalid")).toHaveLength(1);
  const exited = new Promise<void>(done => first.once("exit", () => done())); first.kill("SIGTERM"); await exited;
  await host();
  await login();
  expect((await original()).work.state).toBe("WAITING_USER");
  await page.addInitScript(({ url, token }) => { sessionStorage.setItem("nous_server_url", url); sessionStorage.setItem("nous_server_token", token); }, { url, token });
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const network: Array<{ path: string; status: number }> = [];
  page.on("response", response => { if (response.url().startsWith(url + "/api/")) network.push({ path: new URL(response.url()).pathname, status: response.status() }); });
  await page.goto("/");
  try { await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible(); }
  finally { await info.attach("decision-ui-startup-requests", { body: JSON.stringify({ network, errors }), contentType: "application/json" }); }
  await revealView(page, "Tasks");
  const tasks = page.getByRole("region", { name: "Tasks", exact: true });
  await expect(tasks).toBeVisible();
  await tasks.getByText(objective, { exact: true }).click();
  await expect(tasks.getByRole("status").filter({ hasText: "Check the model settings" })).toBeVisible();
  await expect(tasks.getByText(/fixture\/recovery-model/)).toBeVisible();
  const resume = tasks.getByRole("button", { name: "Resume original task" });
  await expect(resume).toBeEnabled();
  expect((await original()).events.filter((event: { event_type: string }) => event.event_type === "work.model.invalid")).toHaveLength(1);
  const mutations: string[] = [];
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/tasks/action") mutations.push(request.postData() || ""); });
  await resume.click();
  await tasks.getByRole("button", { name: "Review approval" }).click();
  await page.getByRole("button", { name: "Approve Once", exact: true }).click();
  await expect(resume).toBeEnabled();
  await page.getByRole("button", { name: "Close inspector", exact: true }).click();
  expect((await original()).work.state).toBe("WAITING_USER");
  await resume.click();
  await expect.poll(async () => (await original()).work.state).toBe("COMPLETED");
  const after = await original();
  expect(after.work.run_id).toBe(id);
  expect(after.work.result).toBe("Original request restored");
  expect(after.work.action_sequence).toBe(0);
  const inputEvents = after.events.filter((event: { event_type: string }) => event.event_type === "model.invocation.started");
  expect(inputEvents).toHaveLength(2);
  expect(new Set(inputEvents.map((event: { payload: { invocation_id: string } }) => event.payload.invocation_id)).size).toBe(2);
  expect(inputEvents.every((event: { payload: { input_manifest: { scope: string; raw_content_recorded: boolean } } }) => event.payload.input_manifest.scope === "prepared-work-gateway-input" && event.payload.input_manifest.raw_content_recorded === false)).toBe(true);
  expect(JSON.stringify(inputEvents)).not.toContain(objective);

  expect(after.events.filter((event: { event_type: string }) => event.event_type === "work.model.invalid")).toHaveLength(1);
  expect(mutations.map(value => JSON.parse(value))).toEqual([{ action: "resume", task_id: id }, { action: "resume", task_id: id }]);
  const list = await page.request.get(`${url}/api/v1/tasks`, { headers: { Authorization: `Bearer ${token}` } });
  expect((await list.json()).data.tasks.filter((task: { task_kind: string }) => task.task_kind === "work")).toHaveLength(1);
  await info.attach("decision-recovery-scope", { body: JSON.stringify({ real_http: true, real_browser: true, fake_idp: true, fake_model: true, original_run: id, native_installation: false }), contentType: "application/json" });
  expect(errors).toEqual([]);
});

test("Studio reviews two files before resuming the original Work across a restart", async ({ page }, info) => {
  const { directory, url, host, login, mutate } = await workReviewHost(page, "--file-review");
  const first = await host();
  await login();
  const objective = "Create version.py and VERSION with reviewed release metadata";
  const input = { objective, read_only: false, idempotency_key: "file-review-original" };
  const submit = () => fetch(url + "/api/v1/work", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(input) }).then(response => response.json());
  const proposed = await submit();
  expect(proposed.error.code).toBe("NOUS_APPROVAL_REQUIRED");
  expect((await (await mutate(`/api/v1/approvals/${proposed.error.details.approval_request_id}/approve`, {})).json()).ok).toBe(true);
  const admitted = await submit();
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true);
  const id = admitted.data.work.run_id;
  async function inspect() {
    const response = await page.request.get(`${url}/api/v1/work/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    return (await response.json()).data.work;
  }
  await expect.poll(async () => (await inspect()).state).toBe("WAITING_FOR_APPROVAL");
  const pending = (await inspect()).pending_action;
  expect(pending.recovery_policy).toBe("workspace_proposal");
  const exited = new Promise<void>(done => first.once("exit", () => done()));
  first.kill("SIGTERM"); await exited;
  await host(); await login();
  await page.addInitScript(({ url, token }) => { sessionStorage.setItem("nous_server_url", url); sessionStorage.setItem("nous_server_token", token); }, { url, token });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/workspace/proposals")) writes.push(request.url());
  });
  await page.goto("/");
  await revealView(page, "Tasks");
  const tasks = page.getByRole("region", { name: "Tasks", exact: true });
  await tasks.getByText(objective, { exact: true }).click();
  await tasks.getByRole("button", { name: "View Work Activity" }).click();
  const review = page.getByRole("region", { name: "Review Work files" });
  await expect(review).toContainText("+VERSION = 2");
  await expect(review).toContainText("+2");
  await review.screenshot({ path: info.outputPath("two-file-review.png") });
  await review.getByRole("button", { name: "Approve file changes" }).click();
  await expect(review.getByRole("status")).toContainText("APPROVED");
  await expect(readFile(join(directory, "version.py"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(join(directory, "VERSION"))).rejects.toMatchObject({ code: "ENOENT" });
  await page.getByRole("button", { name: "Close inspector" }).click();
  const resume = tasks.getByRole("button", { name: "Resume original task" });
  await resume.click();
  await tasks.getByRole("button", { name: "Review approval" }).click();
  await page.getByRole("button", { name: "Approve Once", exact: true }).click();
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Close inspector" }).click();
  await resume.click();
  await expect.poll(async () => (await inspect()).state).toBe("WAITING_USER");
  const after = await inspect();
  expect(after.run_id).toBe(id);
  expect(after.observations.filter((row: { recovered: boolean }) => row.recovered)).toMatchObject([
    { result: { proposal_id: pending.proposal_id, verification: { verdict: "MATCH" } } },
  ]);
  expect(await readFile(join(directory, "version.py"), "utf8")).toBe("VERSION = 2\n");
  expect(await readFile(join(directory, "VERSION"), "utf8")).toBe("2\n");
  expect(writes).toEqual([]);
});

async function port() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Loopback port unavailable");
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}

test.beforeAll(async () => {
  for (let i = 0; i < 2; i++) {
    const directory = await mkdtemp(join(tmpdir(), "apeir-studio-e2e-"));
    await writeFile(join(directory, "example.py"), "def add(a, b):\n    return a + b\n");
    const selected = await port();
    const process = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "runtime-api", "start", "--port", String(selected)], {
      cwd: resolve(".."), env: { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: directory, NOUS_API_TOKEN: token }, stdio: ["ignore", "pipe", "pipe"],
    });
    let diagnostics = "";
    for (const output of [process.stdout, process.stderr]) output?.on("data", chunk => { diagnostics = (diagnostics + String(chunk)).slice(-8192); });
    process.on("error", error => { diagnostics = error.message; });
    const runtime = { process, directory, url: `http://127.0.0.1:${selected}` }; runtimes.push(runtime);
    await expect.poll(async () => {
      if (process.exitCode !== null) throw new Error(`Owned Runtime exited before readiness (${process.exitCode}): ${diagnostics}`);
      try { return (await fetch(`${runtime.url}/api/v1/status`, { headers: { Authorization: `Bearer ${token}` } })).ok; } catch { return false; }
    }, { message: "Actual model-disabled Runtime startup", timeout: 10000 }).toBe(true);
  }
});
test.afterAll(async () => {
  const failures: string[] = [];
  for (const process of [...producers, ...runtimes.map(runtime => runtime.process)]) {
    if (process.exitCode === null && process.signalCode === null) {
      const completed = await new Promise<boolean>(resolve => {
        const timeout = setTimeout(() => resolve(false), 5000);
        process.once("exit", () => { clearTimeout(timeout); resolve(true); });
        process.kill("SIGTERM");
      });
      if (!completed) {
        const exited = new Promise<void>(resolve => process.once("exit", () => resolve()));
        process.kill("SIGKILL"); await exited;
        failures.push("Owned Runtime failed normal test teardown");
      }
    }
  }
  for (const runtime of runtimes) await rm(runtime.directory, { recursive: true, force: true });
  expect(failures).toEqual([]);
});

async function open(page: Page, url = runtimes[0].url) {
  page.on("pageerror", error => console.error(error.stack || error.message));
  await page.addInitScript(({ url, token }) => {
    sessionStorage.setItem("nous_server_url", url); sessionStorage.setItem("nous_server_token", token);
  }, { url, token });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
}

async function workspaceMenu(page: Page) {
  const summary = page.getByLabel(/^(Workspace menu|工作区菜单)$/, { exact: true });
  if (!(await summary.evaluate(node => (node.parentElement as HTMLDetailsElement).open))) await summary.click();
}
async function settings(page: Page) {
  await page.keyboard.press("Control+Comma");
  const dialog = page.getByRole("region", { name: /^(Application settings|应用设置)$/ });
  await expect(dialog).toBeVisible(); return dialog;
}
async function closeSettings(page: Page) {
  await page.getByRole("region", { name: /^(Application settings|应用设置)$/ }).getByRole("button", { name: /^(Close settings|关闭设置)$/ }).click();
  await expect(page.getByRole("region", { name: /^(Application settings|应用设置)$/ })).toBeHidden();
}
async function changeLanguage(page: Page, value: string) {
  const dialog = await settings(page); await dialog.getByRole("tab", { name: /^(General|通用)$/ }).click(); await dialog.getByLabel("Studio language", { exact: true }).selectOption(value); await closeSettings(page);
}
async function changeTheme(page: Page, value: string) {
  const dialog = await settings(page); await dialog.getByRole("tab", { name: /^(General|通用)$/ }).click(); await dialog.getByLabel("Studio theme", { exact: true }).selectOption(value); await closeSettings(page);
}
async function revealView(page: Page, name: string) {
  await page.getByRole("button", { name: "Search APEIR", exact: true }).click();
  const palette = page.getByRole("dialog", { name: /Search and commands|搜索与命令/ });
  await palette.getByRole("combobox").fill(name);
  await palette.getByRole("option").filter({ hasText: name }).first().click();
}
async function dashboardMenu(page: Page) {
  const summary = page.getByLabel("Dashboard options", { exact: true });
  if (!(await summary.evaluate(node => (node.parentElement as HTMLDetailsElement).open))) await summary.click();
}

async function approveRecordedWorkflowProposal(builder: Locator) {
  const message = await builder.getByRole("alert").textContent();
  const requestId = message?.match(/Approval: ([A-Za-z0-9_-]+)/)?.[1];
  expect(requestId).toBeTruthy();
  // Existing OS-owner CLI approval is independent of the browser/service caller.
  const child = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "approval", "approve", requestId!], { cwd: runtimes[0].directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: runtimes[0].directory }, stdio: "ignore" });
  producers.push(child);
  expect(await new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); })).toBe(0);
}

test("Studio opens one utility at a time and keeps settings in the workspace", async ({ page }, info) => {
  await open(page);
  await page.getByRole("button", { name: "Add panel", exact: true }).click();
  await expect(page.getByRole("region", { name: "Panel library", exact: true })).toBeVisible();
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Layout library", exact: true }).click();
  await page.screenshot({ path: info.outputPath("studio-utility-flow.png"), animations: "disabled" });
  await expect(page.getByRole("region", { name: "Panel library", exact: true })).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Saved layout library", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Layout name", exact: true }).fill("My saved layout draft");
  await page.keyboard.press("Control+Comma");
  await expect(page.getByRole("dialog", { name: "Saved layout library", exact: true })).toBeHidden();
  await expect(page.getByRole("region", { name: "Application settings", exact: true })).toBeVisible();
  expect(await page.locator("dialog[open]").count()).toBe(0);
  await page.getByRole("tab", { name: "Advanced", exact: true }).click();
  await page.getByRole("navigation", { name: "Studio panels", exact: true }).getByRole("button", { name: "Develop", exact: true }).click();
  await expect(page.getByRole("region", { name: "Application settings", exact: true })).toBeHidden();
  await page.keyboard.press("Control+Comma");
  await expect(page.getByRole("tab", { name: "Advanced", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Search and commands" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Search and commands" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Application settings", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Models & credentials", exact: true }).click();
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  const provider = page.getByRole("region", { name: "Provider settings", exact: true });
  await provider.getByLabel("Vendor model ID", { exact: true }).fill("preserved-settings-draft");
  await page.getByRole("navigation", { name: "Studio panels", exact: true }).getByRole("button", { name: "Develop", exact: true }).click();
  await page.keyboard.press("Control+Comma");
  await expect(provider.getByLabel("Vendor model ID", { exact: true })).toHaveValue("preserved-settings-draft");
  await page.screenshot({ path: info.outputPath("settings-in-workspace-source.png"), animations: "disabled" });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search APEIR", exact: true }).fill("Layout library");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Saved layout library", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Layout name", exact: true })).toHaveValue("My saved layout draft");
  await expect(page.getByRole("region", { name: "Application settings", exact: true })).toBeHidden();
});
test("Studio search uses the real Runtime and its inspector leaves the workspace usable", async ({ page }, info) => {
  const fixture = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-c", `from nous_runtime.events import EventStream
from nous_runtime.events.models import RunState
s=EventStream(${JSON.stringify(runtimes[0].directory)})
s.create_run("ux-inspection-original",task_id="ux-read-only-inspection")
s.emit_state_change("ux-inspection-original",RunState.CREATED,task_id="ux-read-only-inspection")`], { cwd: resolve(".."), stdio: ["ignore", "pipe", "pipe"] });
  producers.push(fixture);
  expect(await new Promise(resolve => fixture.once("exit", resolve))).toBe(0);
  const mutations: string[] = [], queries: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(path);
    if (path === "/api/v1/search") queries.push(request.url());
  });
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search APEIR", exact: true }).fill("example.py");
  const result = page.getByRole("option").filter({ hasText: "example.py" });
  await expect(result.first()).toBeVisible(); await result.first().click();
  await expect(page.getByRole("tab", { name: "example.py", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Code editor", exact: true }).first()).toHaveValue("def add(a, b):\n    return a + b\n");
  // Read an original, persisted metadata fixture through the real Runtime.
  // This is a presentation check, not a claim that this seeded run executed.
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search APEIR", exact: true }).fill("ux-read-only-inspection");
  const run = page.getByRole("option").filter({ hasText: "ux-read-only-inspection" });
  await expect(run.first()).toBeVisible(); await run.first().click();
  const inspector = page.getByRole("complementary", { name: "Detail inspector", exact: true });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText("ux-inspection-original");
  await expect(inspector).toContainText("EventStream");
  await revealView(page, "Chat");
  const composer = page.getByRole("textbox", { name: "Message", exact: true }).first();
  await composer.fill("Unsent project discussion");
  await expect(inspector).toBeVisible();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(composer).toHaveValue("Unsent project discussion");
  await expect(page.getByRole("status").filter({ hasText: "Send or clear the current draft" })).toBeVisible();
  await page.keyboard.press("Control+Comma"); await closeSettings(page);
  await expect(composer).toHaveValue("Unsent project discussion");
  await page.screenshot({ path: info.outputPath("docked-inspector-source.png"), animations: "disabled" });
  expect(queries.length).toBeGreaterThanOrEqual(2); expect(mutations).toEqual([]);
});

test("Overview v2 preserves v1 geometry and reads canonical progress without executing Work", async ({ page }, info) => {
  const fixture = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-c", `from nous_runtime.workflow import WorkflowRuntime
from nous_runtime.workflow.models import definition_from_dict
r=WorkflowRuntime(${JSON.stringify(runtimes[0].directory)})
d=definition_from_dict({"workflow_id":"overview.read-reference","version":"1.0.0","trigger":"manual","steps":[{"step_id":"result","step_type":"transform","params":{"value":"actual-result"}}]})
r.register(d)
print(r.start(d.workflow_id,d.version,idempotency_key="overview-original").run_id)`], { cwd: resolve(".."), env: { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: runtimes[0].directory }, stdio: ["ignore", "pipe", "pipe"] });
  producers.push(fixture); let original = "";
  fixture.stdout?.on("data", chunk => { original += String(chunk); });
  expect(await new Promise(resolve => fixture.once("exit", resolve))).toBe(0);
  original = original.trim(); expect(original).toMatch(/^wfr_/);
  const mutations: string[] = [], errors: string[] = []; let reads = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/workflow" && request.method() === "GET") reads++;
    if (url.pathname.startsWith("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(url.pathname);
  });
  await open(page);
  const widgets = ["progress", "progress", "cache", "quick-actions"].map((type, i) => ({ id: `overview-${i}`, type, title: "", x: i % 2 * 6, y: Math.floor(i / 2) * 5, w: 6, h: 5, paused: false }));
  const legacy = { schemaVersion: 1, kind: "dashboard", name: "Overview v1", locale: "en", layout: { type: "row", id: "overview-root", children: [{ type: "tabset", id: "overview-group", children: [{ type: "tab", id: "overview-panel", component: "dashboard", config: { schemaVersion: 1, widgets } }] }] } };
  await page.getByLabel("Import Studio layout", { exact: true }).setInputFiles({ name: "overview-v1.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacy)) });
  await expect(page.getByText("overview.read-reference", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Recorded steps: 1 / 1 · Skipped: 0", { exact: true })).toHaveCount(2);
  await expect(page.getByText(original, { exact: true })).toHaveCount(2);
  expect(reads).toBe(1);
  const originalRead = page.waitForRequest(request => request.method() === "GET" && new URL(request.url()).pathname === `/api/v1/workflow/runs/${original}`);
  await page.getByRole("button", { name: "View result", exact: true }).first().click();
  await originalRead;
  const result = page.locator(".studio-workflow-result");
  await expect(result.getByText("overview.read-reference", { exact: true })).toBeVisible();
  await expect(result.getByText("actual-result", { exact: true })).toBeVisible();
  await expect(result.getByRole("region", { name: "Step outputs", exact: true })).toBeFocused();
  const draftId = page.getByRole("textbox", { name: "Workflow ID", exact: true });
  await draftId.fill("overview.unsaved-draft");
  const overview = page.getByRole("button", { name: "Overview", exact: true });
  await overview.click();
  await page.getByRole("button", { name: "View result", exact: true }).first().click();
  await expect(result.getByText("actual-result", { exact: true })).toBeVisible();
  await expect(draftId).toHaveValue("overview.unsaved-draft");
  await overview.click();
  await expect(page.getByRole("region", { name: "Dashboard builder" })).toBeVisible();
  await page.getByRole("combobox", { name: "Overview mode", exact: true }).selectOption("professional");
  await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
  await page.getByRole("button", { name: "Settings Cache tokens", exact: true }).click();
  await page.getByRole("combobox", { name: "Widget accent", exact: true }).selectOption("info");
  await page.getByRole("combobox", { name: "Widget density", exact: true }).selectOption("compact");
  await page.getByRole("combobox", { name: "Widget icon", exact: true }).selectOption("model");
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  const grip = page.getByRole("button", { name: "Move Cache tokens", exact: true });
  await grip.focus(); await grip.press("ArrowLeft");
  await expect(page.getByRole("alert")).toContainText("Invalid widget position or size");
  await grip.press("Shift+ArrowDown");
  await dashboardMenu(page); await page.getByRole("button", { name: "Save dashboard", exact: true }).click();
  const saved = JSON.parse((await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1")))!);
  const configuration = saved.layout.children[0].children[0].config;
  expect(configuration).toMatchObject({ schemaVersion: 2, mode: "professional" });
  expect(configuration.widgets[2]).toMatchObject({ id: "overview-2", x: 0, y: 5, w: 6, h: 6, presentation: { accent: "info", density: "compact", icon: "model" } });
  expect(configuration.widgets[0]).toEqual(widgets[0]);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Overview mode", exact: true })).toHaveValue("professional");
  await expect(page.locator('[data-widget-id="overview-2"]')).toHaveClass(/widget-accent-info/);
  await page.getByRole("button", { name: "Ask a model", exact: true }).click();
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Keep the original draft; no new model call");
  await revealView(page, "Dashboard");
  await page.getByRole("button", { name: "Ask a model", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Keep the original draft; no new model call");
  expect(errors).toEqual([]); expect(mutations).toEqual([]);
  await writeFile(info.outputPath("overview-v2-real-runtime.json"), JSON.stringify({ original_run_id: original, data_source: "WorkflowStore; real model-disabled Runtime", layout: configuration, runtime_mutations_from_overview: mutations, live_model_calls: 0, native_installation: "NOT_TESTED" }, null, 2));
  await revealView(page, "Dashboard");
  const boxes = await page.locator(".studio-widget").evaluateAll(nodes => nodes.map(node => ({ id: node.getAttribute("data-widget-id"), inline: node.getAttribute("style"), className: node.className, rect: { x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y, width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }, position: getComputedStyle(node).position, transform: getComputedStyle(node).transform, gridWidth: node.parentElement?.getBoundingClientRect().width })));
  await writeFile(info.outputPath("overview-visual-geometry.json"), JSON.stringify(boxes, null, 2));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i].rect, b = boxes[j].rect;
    expect(a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y).toBe(false);
  }
  await page.screenshot({ path: info.outputPath("overview-v2-source-browser.png"), fullPage: true });
});

test("Studio retries transient startup reads and restores the model roster", async ({ page }) => {
  let failedStatus = false;
  let modelReads = 0;
  await page.route("**/api/v1/status", async route => {
    if (failedStatus) { await route.continue(); return; }
    failedStatus = true;
    await route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": "*" }, json: { ok: false, error: { code: "TEMPORARY_UNAVAILABLE", message: "Temporary test interruption" } } });
  });
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/v1/models") modelReads++; });
  await open(page);
  await expect.poll(() => modelReads).toBeGreaterThan(0);
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  await expect(chat.getByRole("combobox", { name: "Model", exact: true })).toBeEnabled();
  expect(failedStatus).toBe(true);
});

test("Studio submits the same original Work only after independent approval", async ({ page }) => {
  await open(page);
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  const draft = chat.getByRole("textbox", { name: "Message", exact: true });
  const run = chat.getByRole("button", { name: "Run as Work", exact: true });
  const objective = "Inspect the workspace for the approved Work handoff";
  await draft.fill(objective);
  await chat.getByRole("combobox", { name: "Mode", exact: true }).selectOption("read_only");
  const posted: Record<string, unknown>[] = [];
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/api/v1/work")) posted.push(request.postDataJSON()); });
  const proposed = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/api/v1/work"));
  await run.click();
  const envelope = await (await proposed).json();
  expect(envelope.error.code).toBe("NOUS_APPROVAL_REQUIRED");
  const requestId = envelope.error.details.approval_request_id;
  await expect(draft).toHaveValue(objective);
  await expect(chat.getByRole("button", { name: "Review Work approval", exact: true })).toBeVisible();

  const child = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "approval", "approve", requestId], {
    cwd: runtimes[0].directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: runtimes[0].directory }, stdio: "ignore",
  });
  producers.push(child);
  expect(await new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); })).toBe(0);
  const admitted = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/api/v1/work"));
  await run.click();
  const original = await (await admitted).json();
  expect(original.ok, JSON.stringify(original)).toBe(true);
  expect(posted).toHaveLength(2);
  expect(posted[1]).toEqual(posted[0]);
  expect(posted[0].idempotency_key).toMatch(/^[a-f0-9-]{36}$/);
  expect(posted[0].read_only).toBe(true);
  await expect(draft).toHaveValue("");
  const read = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith(`/api/v1/work/${original.data.work.run_id}`));
  const activity = page.waitForResponse(response => response.ok() && response.url().includes(`/api/v1/runtime/runs/${original.data.work.run_id}/events?after_sequence=`));
  await chat.getByRole("button", { name: "Open original Work", exact: true }).click();
  expect((await (await read).json()).data.work.run_id).toBe(original.data.work.run_id);
  await expect(page.getByRole("heading", { name: "Original Work", exact: true })).toBeVisible();
  const recorded = await (await activity).json();
  expect(recorded.data.run_id).toBe(original.data.work.run_id);
  expect(recorded.data.events.length).toBeGreaterThan(0);
  await expect(page.getByRole("complementary", { name: "Detail inspector" }).getByRole("region", { name: "Run activity" })).toBeVisible();
  expect(posted).toHaveLength(2);
});

test("Chat stops waiting without claiming backend cancellation or resubmitting the original Run", async ({ page }, info) => {
  await open(page);
  await revealView(page, "Chat");
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  let original = "", submissions = 0, stopped = false;
  let release!: () => void, received!: () => void, settled!: () => void;
  let transportError: unknown;
  const held = new Promise<void>(resolve => { release = resolve; });
  const responseReceived = new Promise<void>(resolve => { received = resolve; });
  const routeSettled = new Promise<void>(resolve => { settled = resolve; });
  await page.route("**/api/v1/chat", async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    submissions += 1; original = String(route.request().postDataJSON().request_id || "");
    try {
      expect(route.request().postDataJSON().agent_mode).toBe("chat");
      // Hold an actual model-disabled Runtime response, not a fabricated reply.
      const response = await route.fetch();
      const reply = await response.json();
      expect(reply.ok, JSON.stringify(reply)).toBe(true);
      expect(reply.data.status).toBe("failed");
      expect(reply.data.model_id).toBe("");
      expect(reply.data.message).toMatch(/no configured model|no model route/i);
      received(); await held;
      try { await route.fulfill({ response }); } catch (error) { if (!stopped) throw error; }
    } catch (error) { transportError = error; received(); }
    finally { settled(); }
  });
  try {
    await expect(chat.getByRole("combobox", { name: "Mode", exact: true })).toHaveValue("chat");
    await chat.getByRole("textbox", { name: "Message", exact: true }).fill("Explain a pure function.");
    await chat.getByTitle("Send (Enter)", { exact: true }).click();
    await responseReceived;
    expect(transportError).toBeUndefined(); expect(original).toMatch(/^[0-9a-f-]{36}$/);
    const liveActivity = chat.getByRole("region", { name: "Run activity", exact: true });
    await expect(liveActivity.getByText("Live activity", { exact: true })).toBeVisible();
    await expect(liveActivity.getByText("Activity details", { exact: true })).toBeVisible();
    const draft = chat.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Keep this follow-up draft"); await draft.press("Enter");
    await expect(draft).toHaveValue("Keep this follow-up draft"); expect(submissions).toBe(1);
    const aborted = page.waitForEvent("requestfailed", { predicate: request => request.url().endsWith("/api/v1/chat") && request.method() === "POST" });
    stopped = true;
    await chat.getByRole("button", { name: "Stop waiting", exact: true }).click();
    expect((await aborted).failure()?.errorText).toContain("ERR_ABORTED");
    release(); await routeSettled;
    await expect(chat.getByText(/Runtime cancellation is unconfirmed/)).toBeVisible();
    await expect(chat.getByText(original, { exact: true })).toBeVisible();
    const inspected = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === `/api/v1/runtime/runs/${original}/events`);
    await chat.getByRole("button", { name: "Execution activity", exact: true }).click();
    const response = await inspected;
    expect(response.status()).toBe(200);
    const envelope = await response.json();
    expect(envelope.data.run_id).toBe(original);
    expect(envelope.data.events.length).toBeGreaterThan(0);
    const history = chat.getByRole("region", { name: "Recorded execution activity", exact: true });
    await expect(history.getByText("Activity details", { exact: true })).toBeVisible();
    expect(submissions).toBe(1);
    await expect(chat.getByRole("button", { name: "Stop waiting", exact: true })).toBeHidden();
    await writeFile(info.outputPath("chat-original-run-after-stop-source.json"), JSON.stringify({
      scope: "Actual model-disabled HTTP/Chromium; not live inference or backend cancellation",
      original_run_id: original, submissions, browser_request_aborted: true,
      backend_cancellation_confirmed: false, external_provider_calls: 0,
      event_types: (envelope.data.events as Array<{ event_type: string }>).map(event => event.event_type),
      follow_up_draft_retained: await draft.inputValue() === "Keep this follow-up draft",
    }, null, 2));
    await page.screenshot({ path: info.outputPath("chat-original-run-after-stop-source.png"), fullPage: true });
    const restored = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith(`/api/v1/chat/requests/${original}`));
    await page.reload();
    await expect(chat).toBeVisible();
    const recovered = await (await restored).json();
    expect(recovered.ok).toBe(true);
    expect(recovered.data.status).toBe("failed");
    expect(recovered.data.run_id).toBe(original);
    expect(submissions).toBe(1);
  } finally { release(); if (submissions) await routeSettled; }
});

test("Studio loads a saved hidden module on first use and preserves its configuration draft", async ({ page }, info) => {
  const layout = { schemaVersion: 1, kind: "workspace", name: "On-demand modules", locale: "en", layout: { type: "row", id: "module-root", children: [{ type: "tabset", id: "module-group", active: true, selected: 0, children: [{ type: "tab", id: "module-chat", name: "Chat", component: "chat" }, { type: "tab", id: "module-models", name: "Models", component: "models" }] }] } };
  await page.addInitScript(value => localStorage.setItem("apeir.studio.layout.v1", JSON.stringify(value)), layout);
  let modelReads = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/v1/developer/model-lab") modelReads++; });
  await open(page);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await info.attach("hidden-module-startup-reads", { body: JSON.stringify({ model_lab_reads: modelReads, scope: "one saved hidden Models panel; source Chromium; not whole-app performance" }), contentType: "application/json" });
  expect(modelReads).toBe(0);
  await revealView(page, "Models");
  const connections = page.getByRole("region", { name: "Provider settings", exact: true });
  await expect(connections).toBeVisible();
  await expect.poll(() => modelReads).toBe(1);
  await connections.getByRole("button", { name: "Add model", exact: true }).click();
  await connections.getByLabel("Vendor model ID", { exact: true }).fill("unsaved-review-model");
  await page.getByRole("tab", { name: "Usage", exact: true }).click();
  await expect(connections).toBeHidden();
  await expect(page.getByLabel("Usage accounting", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Run records", exact: true }).click();
  await page.getByRole("tab", { name: "Connections", exact: true }).click();
  await expect(connections.getByLabel("Vendor model ID", { exact: true })).toHaveValue("unsaved-review-model");
  await revealView(page, "Chat");
  await revealView(page, "Models");
  await expect(connections.getByLabel("Vendor model ID", { exact: true })).toHaveValue("unsaved-review-model");
  expect(modelReads).toBe(1);
  await info.attach("module-lifecycle-acceptance", { body: JSON.stringify({ hidden_startup_reads: 0, reads_after_first_open: modelReads, reads_after_tab_switch_and_reopen: modelReads, draft_preserved: true, external_model_calls: 0 }), contentType: "application/json" });
  await page.locator(".studio-panel-host").filter({ has: connections }).screenshot({ path: info.outputPath("models-modular-source.png") });
  await connections.getByRole("button", { name: "Cancel editing" }).click();
});

test("Studio configures and inspects saved Providers through the real model-disabled Runtime", async ({ page }, info) => {
  await open(page);
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("Models");
  await page.getByRole("button", { name: "Models", exact: true }).click();
  const settings = page.getByRole("region", { name: "Provider settings", exact: true });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Add model", exact: true }).click();
  await settings.getByLabel("Protocol template", { exact: true }).selectOption("openai_compatible");
  await settings.getByLabel("Provider ID", { exact: true }).fill("studio-example");
  await settings.getByLabel("Name", { exact: true }).fill("Studio reference");
  await settings.getByLabel("Endpoint", { exact: true }).fill("http://127.0.0.1:9/v1");
  await settings.getByLabel("Vendor model ID", { exact: true }).fill("original-example");
  await settings.getByRole("button", { name: "Save Provider", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Edit studio-example" })).toBeVisible();
  const before = JSON.parse(await readFile(join(runtimes[0].directory, ".nous", "providers.json"), "utf8"));
  expect(before["studio-example"].model).toBe("original-example");
  await settings.getByRole("button", { name: "Edit studio-example" }).click();
  await settings.getByLabel("Vendor model ID", { exact: true }).fill("reviewed-example");
  await settings.getByRole("button", { name: "Save Provider", exact: true }).click();
  await expect(settings.getByText("reviewed-example · http://127.0.0.1:9/v1")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Provider settings", exact: true }).getByText("reviewed-example · http://127.0.0.1:9/v1")).toBeVisible();
  const settingsAfter = page.getByRole("region", { name: "Provider settings", exact: true });
  await expect(settingsAfter.getByRole("button", { name: "Run inference test" })).toBeDisabled();
  await settingsAfter.screenshot({ path: info.outputPath("studio-model-settings-source.png") });
  await settingsAfter.getByRole("button", { name: "Remove studio-example" }).click();
  await settingsAfter.getByRole("button", { name: "Confirm remove studio-example" }).click();
  await expect(settingsAfter.getByRole("alert")).toBeVisible();
  await expect(settingsAfter.getByRole("button", { name: "Edit studio-example" })).toBeVisible();
  const after = JSON.parse(await readFile(join(runtimes[0].directory, ".nous", "providers.json"), "utf8"));
  expect(after["studio-example"].model).toBe("reviewed-example");
  await page.screenshot({ path: info.outputPath("studio-model-settings-approval-denied.png"), fullPage: true });
  await info.attach("model-disabled-provider-acceptance", { body: JSON.stringify({ configuration_saved: true, updated: true, reload_same_configuration: true, denied_removal_preserved_original: true, model_inference: "NOT_RUN", external_model_calls: 0 }), contentType: "application/json" });
});

test("Studio restores safe layouts, preserves drafts while docking and isolates Controller changes", async ({ page }, info) => {
  const errors: string[] = []; const mutations: string[] = []; let fileReads = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (!request.url().includes("/api/")) return;
    if (!["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url());
    if (request.url().includes("developer/workspace/file")) fileReads++;
  });
  await open(page);
  await workspaceMenu(page);
  await page.getByRole("combobox", { name: "Template", exact: true }).selectOption("software");
  await page.getByRole("button", { name: "Apply preset", exact: true }).click();
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Save layout", exact: true }).click();
  const saved = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
  await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"))).toBe(saved);
  await page.getByRole("button", { name: /example.py/ }).click();
  const editor = page.getByRole("textbox", { name: "Code editor", exact: true });
  await editor.fill("PRIVATE_DRAFT_CONTROLLER_A"); const originalReads = fileReads;
  await expect(page.getByRole("button", { name: "Customize Overview", exact: true })).toHaveCount(0);
  await page.locator(".flexlayout__tab_button").filter({ hasText: "Workspace Editor" }).first().dragTo(page.locator(".flexlayout__tab_button").filter({ hasText: "Chat" }).first());
  await expect(editor).toHaveValue("PRIVATE_DRAFT_CONTROLLER_A"); expect(fileReads).toBe(originalReads);
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByText("Save or resolve protected editor drafts", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("operations console");
  await page.getByRole("button", { name: "Operations Console", exact: true }).click();
  await page.getByText("Controller connection", { exact: true }).click();
  await page.getByRole("textbox", { name: "API URL" }).fill(runtimes[1].url);
  await page.getByLabel("Service session token", { exact: true }).fill(token);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Controller connection changed.", { exact: false })).toBeVisible();
  expect(await page.content()).not.toContain("PRIVATE_DRAFT_CONTROLLER_A");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("PRIVATE_DRAFT_CONTROLLER_A");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export previous private drafts", exact: true }).click();
  const file = await downloaded; const path = await file.path();
  expect(await readFile(path!, "utf8")).toContain("PRIVATE_DRAFT_CONTROLLER_A");
  await page.screenshot({ path: info.outputPath("studio-controller-isolation-source-browser.png"), fullPage: true });
  expect(errors).toEqual([]); expect(mutations).toEqual([]);
});

test("EventStream widgets retain their authenticated workspace owner across Controller changes", async ({ page }, info) => {
  const errors: string[] = [], mutations: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  for (const [index, runtime] of runtimes.entries()) {
    // Trusted test producer, separate process. This is diagnostic fixture data, not Work evidence.
    const producer = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-c", `from nous_runtime.events.bus import get_event_bus; b=get_event_bus(); b.publish("qualification.workspace-${index}"); b.shutdown()`], { cwd: resolve(".."), env: { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: runtime.directory }, stdio: "ignore" });
    producers.push(producer);
    const exit = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { producer.kill("SIGTERM"); reject(new Error("Owned diagnostic producer startup deadline exceeded")); }, 10000);
      producer.once("error", error => { clearTimeout(timer); reject(error); });
      producer.once("exit", code => { clearTimeout(timer); resolve(code); });
    });
    expect(exit).toBe(0);
  }
  await open(page); await workspaceMenu(page);
  await page.getByRole("combobox", { name: "Template", exact: true }).selectOption("blank");
  await page.getByRole("button", { name: "Apply preset", exact: true }).click();
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("dashboard");
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
  await page.getByRole("combobox", { name: "Widget type", exact: true }).selectOption("events");
  await page.getByRole("button", { name: "Add widget", exact: true }).click();
  await expect(page.getByText("qualification.workspace-0", { exact: false })).toBeVisible();
  await expect(page.getByText("qualification.workspace-1", { exact: false })).toHaveCount(0);
  await dashboardMenu(page);
  await page.getByRole("button", { name: "Save dashboard", exact: true }).click();
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("operations console");
  await page.getByRole("button", { name: "Operations Console", exact: true }).click();
  await page.getByText("Controller connection", { exact: true }).click();
  await page.getByRole("textbox", { name: "API URL" }).fill(runtimes[1].url);
  await page.getByLabel("Service session token", { exact: true }).fill(token);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Controller connection changed.", { exact: false })).toBeVisible();
  await revealView(page, "Dashboard");
  await expect(page.getByText("qualification.workspace-1", { exact: false })).toBeVisible();
  await expect(page.getByText("qualification.workspace-0", { exact: false })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("studio-event-workspace-owner-source-browser.png"), fullPage: true });
  expect(errors).toEqual([]); expect(mutations).toEqual([]);
});

test("malicious layouts fail closed and missing components never load executable code", async ({ page }, info) => {
  const mutations: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(page);
  const layout = { schemaVersion: 1, kind: "workspace", name: "Example", locale: "en", layout: { type: "row", id: "root", children: [{ type: "tabset", id: "g", children: [{ type: "tab", id: "p", component: "example.telemetry" }] }] } };
  const input = page.getByLabel("Import Studio layout", { exact: true });
  await input.setInputFiles({ name: "rejected.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...layout, token: "FAKE_UNTRUSTED_FIELD" })) });
  await expect(page.getByText("Unsupported or sensitive layout field.", { exact: false })).toBeVisible();
  await input.setInputFiles({ name: "missing.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(layout)) });
  await expect(page.getByText("Missing Component / 缺失组件", { exact: true })).toBeVisible();
  await workspaceMenu(page);
  await changeTheme(page, "dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("studio-mobile-dark-source-browser.png"), fullPage: true });
  expect(mutations).toEqual([]);
});

test("Dashboard uses real Runtime reads, moves/resizes widgets and restores safe settings", async ({ page }, info) => {
  const errors: string[] = [], mutations: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(page);
  await workspaceMenu(page);
  await page.getByRole("combobox", { name: "Template", exact: true }).selectOption("blank");
  await page.getByRole("button", { name: "Apply preset", exact: true }).click();
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("dashboard");
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await expect(page.getByRole("region", { name: "Dashboard builder" })).toBeVisible();
  await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
  // A pre-polish version-1 Dashboard keeps its exact six-row geometry.
  const legacy = { schemaVersion: 1, kind: "dashboard", name: "Legacy Dashboard", locale: "en", layout: { type: "row", id: "root", children: [{ type: "tabset", id: "g", children: [{ type: "tab", id: "p", component: "dashboard", config: { schemaVersion: 1, widgets: ["runtime", "kernel", "nodes", "works", "usage", "evidence"].map((type, i) => ({ id: `widget-${i + 1}`, type, title: "", x: (i % 3) * 4, y: Math.floor(i / 3) * 6, w: 4, h: 6, paused: false })) } }] }] } };
  await page.getByLabel("Import dashboard", { exact: true }).setInputFiles({ name: "legacy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacy)) });
  await expect(page.locator('[data-widget-id="widget-1"] [data-state="ONLINE"]')).toBeVisible();
  await expect(page.getByText("No records reported", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Settings Nodes", exact: true }).click();
  await page.getByRole("textbox", { name: "Widget title" }).fill("My authorized nodes");
  await page.getByRole("spinbutton", { name: "Widget w", exact: true }).fill("5");
  await expect(page.getByRole("alert")).toContainText("bounds"); // x=8,w=5 cannot fit the 12-column grid.
  await page.getByRole("spinbutton", { name: "Widget y", exact: true }).fill("12");
  await page.getByRole("spinbutton", { name: "Widget x", exact: true }).fill("0");
  await page.getByRole("spinbutton", { name: "Widget w", exact: true }).fill("5");
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  const handle = page.getByRole("button", { name: "Move Runtime", exact: true });
  const before = await handle.boundingBox(); expect(before).not.toBeNull();
  await handle.hover(); await page.mouse.down(); await page.mouse.move(before!.x + before!.width / 2 + 1000, before!.y + before!.height / 2, { steps: 12 }); await page.mouse.up();
  await expect.poll(async () => (await handle.boundingBox())!.x).toBeGreaterThan(before!.x + 400);
  const nodeResize = page.locator('[data-widget-id="widget-3"] .react-resizable-handle');
  await nodeResize.hover(); const corner = await nodeResize.boundingBox(); expect(corner).not.toBeNull();
  await page.mouse.down(); await page.mouse.move(corner!.x + 110, corner!.y + 60, { steps: 12 }); await page.mouse.up();
  await dashboardMenu(page);
  await page.getByRole("button", { name: "Save dashboard", exact: true }).click();
  const saved = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
  const persisted = JSON.parse(saved!);
  const configurations: Array<{ widgets: Array<{ id: string; x: number; y: number; w: number; h: number }> }> = [];
  const visit = (node: { config?: { widgets: Array<{ id: string; x: number; y: number; w: number; h: number }> }; children?: unknown[] }) => { if (node.config) configurations.push(node.config); node.children?.forEach(child => visit(child as typeof node)); }; visit(persisted.layout);
  expect(configurations[0].widgets.find(widget => widget.id === "widget-1")!.x).toBeGreaterThan(0);
  expect(configurations[0].widgets.find(widget => widget.id === "widget-3")!.w).toBeGreaterThan(5);
  expect(configurations[0].widgets.find(widget => widget.id === "widget-3")!.h).toBeGreaterThan(6);
  expect(saved).toContain("My authorized nodes"); expect(saved).not.toContain(token);
  await dashboardMenu(page);
  const downloaded = page.waitForEvent("download"); await page.getByRole("button", { name: "Export dashboard", exact: true }).click();
  const file = await downloaded; const path = await file.path(); const exported = await readFile(path!, "utf8");
  expect(JSON.parse(exported).kind).toBe("dashboard");
  await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move My authorized nodes", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
  await expect(page.getByRole("button", { name: "Move My authorized nodes", exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"))).toBe(saved);
  await page.getByLabel("Import dashboard", { exact: true }).setInputFiles({ name: "dashboard.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await expect(page.getByText("Dashboard imported. No Runtime operation was executed.", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Widget type", exact: true }).selectOption("gpu");
  await page.getByRole("button", { name: "Add widget", exact: true }).click();
  await expect(page.getByText("No metric source", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settings GPU Metrics", exact: true }).click();
  await page.getByRole("checkbox", { name: "Pause display", exact: true }).check();
  await expect(page.getByText("Updates paused", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("studio-dashboard-real-runtime-source-browser.png"), fullPage: true });
  expect(errors).toEqual([]); expect(mutations).toEqual([]);
});

test("named templates and Workspace layouts persist without crossing Controller scope", async ({ page }, info) => {
  const errors: string[] = [], mutations: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(page);
  await workspaceMenu(page);
  await page.getByRole("combobox", { name: "Template", exact: true }).selectOption("network");
  await page.getByRole("button", { name: "Apply preset", exact: true }).click();
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Layout library", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Saved layout library", exact: true });
  await library.getByRole("combobox", { name: "Layout scope", exact: true }).selectOption("workspace");
  await library.getByRole("textbox", { name: "Layout name", exact: true }).fill("Workspace A layout");
  await library.getByRole("button", { name: "Save current as new", exact: true }).click();
  await expect(library.getByRole("button", { name: "Workspace A layout · workspace", exact: true })).toBeVisible();
  const original = await page.evaluate(() => localStorage.getItem("apeir.studio.library.v1"));
  expect(original).not.toContain(runtimes[0].directory); expect(original).not.toContain(token); expect(original).not.toContain(runtimes[0].url);
  const workspaceA = JSON.parse(original!).entries[0].scope.workspace;
  await library.getByRole("combobox", { name: "Layout scope", exact: true }).selectOption("template");
  await library.getByRole("textbox", { name: "Layout name", exact: true }).fill("Reusable template");
  await library.getByRole("button", { name: "Save current as new", exact: true }).click();
  await expect(library.getByRole("button", { name: "Reusable template · template", exact: true })).toBeVisible();
  await library.getByRole("button", { name: "Duplicate selected", exact: true }).click();
  await expect(library.getByRole("button", { name: "Reusable template copy · template", exact: true })).toBeVisible();
  await library.getByRole("textbox", { name: "Layout name", exact: true }).fill("Renamed template");
  await library.getByRole("button", { name: "Rename selected", exact: true }).click();
  await expect(library.getByRole("button", { name: "Renamed template · template", exact: true })).toBeVisible();
  const download = page.waitForEvent("download"); await library.getByRole("button", { name: "Export selected", exact: true }).click();
  const exportedFile = await download; const exported = JSON.parse(await readFile((await exportedFile.path())!, "utf8"));
  expect(exported.kind).toBe("template"); expect(exported.name).toBe("Renamed template"); expect(JSON.stringify(exported)).not.toContain(workspaceA);
  await library.getByRole("button", { name: "Load selected", exact: true }).click();
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Save layout", exact: true }).click();
  await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("apeir.studio.layout.v1")!).name)).toBe("Renamed template");
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("operations console");
  await page.getByRole("button", { name: "Operations Console", exact: true }).click();
  await page.getByText("Controller connection", { exact: true }).click();
  await page.getByRole("textbox", { name: "API URL" }).fill(runtimes[1].url);
  await page.getByLabel("Service session token", { exact: true }).fill(token);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Controller connection changed.", { exact: false })).toBeVisible();
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Layout library", exact: true }).click();
  await expect(library.getByRole("button", { name: "Workspace A layout · workspace", exact: true })).toHaveCount(0);
  await expect(library.getByRole("button", { name: "Renamed template · template", exact: true })).toBeVisible();
  await library.getByRole("combobox", { name: "Layout scope", exact: true }).selectOption("workspace");
  await library.getByRole("textbox", { name: "Layout name", exact: true }).fill("Workspace B layout");
  await library.getByRole("button", { name: "Save current as new", exact: true }).click();
  await expect(library.getByRole("button", { name: "Workspace B layout · workspace", exact: true })).toBeVisible();
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem("apeir.studio.library.v1")!).entries);
  expect(records.find((entry: { document: { name: string } }) => entry.document.name === "Workspace B layout").scope.workspace).not.toBe(workspaceA);
  expect(records.find((entry: { document: { name: string } }) => entry.document.name === "Workspace A layout").scope.workspace).toBe(workspaceA);
  await expect(library.getByRole("button", { name: "Workspace A layout · workspace", exact: true })).toHaveCount(0);
  const other = await page.context().newPage();
  other.on("pageerror", error => errors.push(error.message));
  other.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(other); await workspaceMenu(other); await other.getByRole("button", { name: "Layout library", exact: true }).click();
  const otherLibrary = other.getByRole("dialog", { name: "Saved layout library", exact: true });
  await otherLibrary.getByRole("textbox", { name: "Layout name", exact: true }).fill("Concurrent global layout");
  await otherLibrary.getByRole("button", { name: "Save current as new", exact: true }).click();
  await expect(otherLibrary.getByRole("button", { name: "Concurrent global layout · global", exact: true })).toBeVisible();
  await expect(library.getByText("Library changed in another window.", { exact: false })).toBeVisible();
  await library.getByRole("button", { name: "Rename selected", exact: true }).click();
  await expect(library.getByText("Library changed in another window.", { exact: false })).toBeVisible();
  await library.getByRole("button", { name: "Reload library", exact: true }).click();
  await expect(library.getByRole("button", { name: "Concurrent global layout · global", exact: true })).toBeVisible();
  await expect(library.getByRole("button", { name: "Workspace B layout · workspace", exact: true })).toBeVisible();
  await other.close();
  await page.screenshot({ path: info.outputPath("studio-layout-library-source-browser.png"), fullPage: true });
  expect(errors).toEqual([]); expect(mutations).toEqual([]);
});

test("Studio keeps the everyday view compact and layout editing explicit across themes and small screens", async ({ page }, info) => {
  const errors: string[] = [], mutations: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(page); await workspaceMenu(page);
  await page.getByRole("combobox", { name: "Template", exact: true }).selectOption("blank");
  await page.getByRole("button", { name: "Apply preset", exact: true }).click();
  await page.getByRole("button", { name: "Add panel", exact: true }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("dashboard");
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  const dashboard = page.getByRole("region", { name: "Dashboard builder" });
  await expect(dashboard.getByRole("button", { name: "Project files", exact: true })).toBeVisible();
  await expect(dashboard.getByRole("heading", { name: "Workflow Progress", exact: true })).toBeVisible();
  await expect(dashboard.locator(".studio-widget")).toHaveCount(3);
  await dashboard.getByRole("button", { name: "Model settings", exact: true }).click();
  const preferences = page.getByRole("region", { name: "Application settings" });
  await expect(preferences.getByRole("tab", { name: "Models & credentials", exact: true })).toHaveAttribute("aria-selected", "true");
  await closeSettings(page);
  await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
  for (const type of ["runtime", "kernel", "usage"]) {
    await dashboard.getByRole("combobox", { name: "Widget type", exact: true }).selectOption(type);
    await dashboard.getByRole("button", { name: "Add widget", exact: true }).click();
  }
  await page.getByRole("button", { name: "Done editing", exact: true }).click();
  await expect(dashboard.locator('[data-state="ONLINE"]')).toBeVisible();
  await expect(dashboard.locator('[data-state="UNCONFIGURED"]')).toBeVisible();
  await expect(dashboard.getByText("No model requests yet", { exact: true })).toBeVisible();
  await expect(dashboard.getByRole("button", { name: /Settings|Remove|Move / })).toHaveCount(0);
  await expect(page.locator(".studio-toolbar-actions > button")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Search APEIR", exact: true })).toBeVisible();
  await workspaceMenu(page); await page.getByRole("button", { name: "Save layout", exact: true }).click();
  const original = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
  expect(original).toContain('"h":4');
  await page.keyboard.press("Escape");
  const card = dashboard.locator('[data-widget-id="widget-1"]');
  const before = await card.boundingBox(); expect(before).not.toBeNull();
  await card.locator("header").hover(); await page.mouse.down(); await page.mouse.move(before!.x + 300, before!.y + 100, { steps: 8 }); await page.mouse.up();
  const after = await card.boundingBox(); expect(after!.x).toBe(before!.x); expect(after!.y).toBe(before!.y);
  await workspaceMenu(page); await page.getByRole("button", { name: "Save layout", exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"))).toBe(original);
  for (const theme of ["light", "dark"]) {
    await changeTheme(page, theme);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await expect.poll(() => page.getByRole("button", { name: "Customize Overview", exact: true }).evaluate(node => {
      const probe = document.createElement("span"); probe.style.backgroundColor = "var(--nous-surface)"; document.body.appendChild(probe);
      const expected = getComputedStyle(probe).backgroundColor; probe.remove();
      return getComputedStyle(node).backgroundColor === expected;
    })).toBe(true);
    const contrasts = await dashboard.locator(".studio-service-state .studio-status").evaluateAll(nodes => {
      const rgb = (color: string) => { const values = color.match(/[\d.]+/g)!.map(Number); return color.startsWith("color(") ? values.slice(0, 3) : values.slice(0, 3).map(value => value / 255); };
      const luminance = (values: number[]) => values.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
      return nodes.map(node => { const foreground = luminance(rgb(getComputedStyle(node).color)); const background = luminance(rgb(getComputedStyle(node.closest(".studio-widget")!).backgroundColor)); return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05); });
    });
    expect(contrasts.length).toBe(2); expect(contrasts.every(ratio => ratio >= 4.5)).toBe(true);
    await page.screenshot({ path: info.outputPath(`studio-overview-${theme}-source-browser.png`), fullPage: true, animations: "disabled" });
  }
  await page.keyboard.press("Control+Alt+l");
  await expect(page.getByRole("button", { name: "Done editing", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Settings Runtime", exact: true }).focus();
  expect(await page.getByRole("button", { name: "Settings Runtime", exact: true }).evaluate(node => getComputedStyle(node).outlineStyle)).not.toBe("none");
  await page.keyboard.press("Enter"); await expect(page.getByRole("form", { name: "Widget settings" })).toBeVisible();
  await page.keyboard.press("Escape"); await expect(page.getByRole("form", { name: "Widget settings" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Done editing", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Alt+l"); await expect(page.getByRole("form", { name: "Widget settings" })).toHaveCount(0);
  await changeLanguage(page, "zh");
  await workspaceMenu(page); await page.getByRole("button", { name: "保存布局", exact: true }).click(); await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "自定义概览", exact: true })).toBeVisible();
  await expect(dashboard.getByText("尚无模型请求", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(card).toHaveCSS("position", "relative");
  await expect.poll(async () => { const bounds = await dashboard.locator(".studio-widget").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect())); return bounds.every(bounds => bounds.x >= 0 && bounds.right <= 390); }).toBe(true);
  await page.screenshot({ path: info.outputPath("studio-overview-zh-small-source-browser.png"), fullPage: true, animations: "disabled" });
  await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "自定义概览", exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("apeir.studio.layout.v1")!).schemaVersion)).toBe(1);
  expect(errors).toEqual([]); expect(mutations).toEqual([]);
});

test("Project notes save through approval, refresh from disk and attach only in the current project", async ({ page }, info) => {
  const directory = await mkdtemp(join(tmpdir(), "apeir-project-notes-"));
  const selected = await port();
  const url = `http://127.0.0.1:${selected}`;
  const host = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", [resolve("e2e/automation_host.py"), "--workspace", directory, "--port", String(selected)], {
    cwd: directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: directory, NOUS_API_TOKEN: token, NOUS_NO_INTELLIGENCE: "1" }, stdio: "ignore",
  });
  runtimes.push({ process: host, directory, url });
  const headers = { Authorization: `Bearer ${token}` };
  await expect.poll(async () => {
    if (host.exitCode !== null) throw new Error("Project notes test host exited before readiness");
    try { return (await page.request.get(`${url}/api/v1/status`, { headers })).ok(); } catch { return false; }
  }, { timeout: 10000 }).toBe(true);
  const verifier = "fake-project-notes-pkce-" + "x".repeat(64);
  const challenge = await page.request.post(`${url}/api/v1/control/human/challenge`, { headers, data: { code_challenge: createHash("sha256").update(verifier).digest("base64url") } });
  const { data } = await challenge.json();
  const nonce = new URL(data.authorization_url).searchParams.get("nonce");
  const session = await page.request.post(`${url}/api/v1/control/human/session`, { headers, data: { challenge_id: data.challenge_id, code: `fake-automation-code:${nonce}`, code_verifier: verifier } });
  expect((await session.json()).ok).toBe(true);
  await open(page, url);
  await revealView(page, "Dashboard");
  const names = { path: "PROJECT_CONTEXT.md", update: "The next release requires offline startup." };
  const draft = "# Release task\n\n- Owner: Studio team\n- Acceptance: USB workspace opens\n";
  const dashboard = page.getByRole("region", { name: "Dashboard builder" });
  const note = dashboard.locator(".studio-widget").filter({ has: page.getByRole("heading", { name: "Project notes", exact: true }) });
  await note.getByRole("button", { name: "Create project notes", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Workspace file path", exact: true })).toHaveValue(names.path);
  await expect(readFile(join(directory, names.path))).rejects.toMatchObject({ code: "ENOENT" });
  await page.getByRole("textbox", { name: "Code editor", exact: true }).fill(draft);
  await page.getByRole("button", { name: "Save…", exact: true }).click();
  await page.getByRole("button", { name: "Save atomically", exact: true }).click();
  const approval = page.getByRole("button", { name: "Approve once and save", exact: true });
  await expect(approval).toBeInViewport();
  await expect(readFile(join(directory, names.path))).rejects.toMatchObject({ code: "ENOENT" });
  await approval.click();
  await expect.poll(() => readFile(join(directory, names.path), "utf8").catch(() => "")).toBe(draft);

  await revealView(page, "Dashboard");
  await expect(note.getByText("Owner: Studio team", { exact: false })).toBeVisible({ timeout: 8000 });
  await writeFile(join(directory, names.path), names.update + "\n");
  await expect(note.getByText(names.update, { exact: true })).toBeVisible({ timeout: 8000 });
  await workspaceMenu(page);
  await page.getByRole("button", { name: "Save layout", exact: true }).click();
  const saved = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
  expect(saved).toContain("project-notes");
  expect(saved).not.toContain(names.update);
  expect(saved).not.toContain(createHash("sha256").update(names.update + "\n").digest("hex"));
  await page.reload();
  await expect(note.getByText(names.update, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("studio-project-notes.png"), animations: "disabled" });
  const mutations: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(new URL(request.url()).pathname); });
  await note.getByRole("button", { name: "Attach to chat", exact: true }).click();
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  await expect(chat.getByLabel("Selected workspace reference")).toContainText(names.path);
  expect(mutations).toEqual([]);
  await revealView(page, "Operations Console");
  await page.getByText("Controller connection", { exact: true }).click();
  // Browser cookies are scoped by hostname. Keep the two Controllers' HTTP identities distinct.
  await page.getByRole("textbox", { name: "API URL" }).fill(runtimes[1].url.replace("127.0.0.1", "localhost"));
  await page.getByLabel("Service session token", { exact: true }).fill(token);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Controller connection changed.", { exact: false })).toBeVisible();
  await revealView(page, "Dashboard");
  await expect(note.getByRole("button", { name: "Create project notes", exact: true })).toBeVisible();
  await expect(page.getByText(names.update, { exact: true })).toHaveCount(0);
  await revealView(page, "Chat");
  await expect(chat.getByLabel("Selected workspace reference")).toHaveCount(0);
});

test("Studio retains readable controls at browser 2x DPI with touch and keyboard access", async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await context.newPage(); const errors: string[] = [], mutations: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  try {
    await open(page); await workspaceMenu(page);
    await page.getByRole("combobox", { name: "Template", exact: true }).selectOption("blank");
    await page.getByRole("button", { name: "Apply preset", exact: true }).click();
    const add = page.getByRole("button", { name: "Add panel", exact: true });
    expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await add.focus(); await page.keyboard.press("Tab");
    await expect(page.getByLabel(/^(Workspace menu|工作区菜单)$/, { exact: true })).toBeFocused();
    await page.keyboard.press("Control+Shift+p");
    await expect(page.getByRole("textbox", { name: "Search panels" })).toBeFocused();
    await page.getByRole("textbox", { name: "Search panels" }).fill("dashboard");
    await page.getByRole("button", { name: "Dashboard", exact: true }).click();
    await expect(page.getByRole("button", { name: "Project files", exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("studio-overview-2x-touch-source-browser.png"), fullPage: true, animations: "disabled" });
    expect(errors).toEqual([]); expect(mutations).toEqual([]);
  } finally { await context.close(); }
});

test("Workflow Builder registers and runs the canonical definition, retains the original run and rejects self-approval", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await open(page);
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("workflow");
  await page.getByRole("button", { name: "Workflow Builder", exact: true }).click();
  const builder = page.getByRole("region", { name: "Workflow Builder" });
  await expect(builder).toBeVisible();
  await expect(builder.locator(".react-flow__node")).toHaveCount(1);
  await builder.getByRole("textbox", { name: "Workflow ID", exact: true }).fill("studio.browser-real");
  await builder.getByRole("combobox", { name: "Step type" }).selectOption("transform");
  await builder.locator(".react-flow__pane").click({ button: "right", position: { x: 180, y: 220 } });
  await page.getByRole("menuitem", { name: "Value / transform", exact: true }).click();
  await builder.getByRole("button", { name: "Validate", exact: true }).click();
  await expect(builder.getByRole("status")).toContainText("VALID");
  await expect(builder.locator(".react-flow__node")).toHaveCount(2);
  await builder.locator(".react-flow__node").first().locator(".react-flow__handle.source").dragTo(builder.locator(".react-flow__node").nth(1).locator(".react-flow__handle.target"));
  await expect(builder.locator(".react-flow__edge")).toHaveCount(1);
  await builder.locator(".react-flow__node").nth(1).click();
  await page.keyboard.press("Delete");
  await expect(builder.locator(".react-flow__node")).toHaveCount(1);
  await builder.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(builder.locator(".react-flow__node")).toHaveCount(2);
  await expect(builder.locator(".react-flow__edge")).toHaveCount(1);
  await builder.getByRole("button", { name: "Arrange", exact: true }).click();
  await builder.locator(".react-flow__node").first().click();
  await builder.locator("summary").filter({ hasText: /^Advanced parameters/ }).click();
  await builder.getByRole("textbox", { name: "Step parameters", exact: true }).fill("{");
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await builder.getByRole("button", { name: "Apply parameters", exact: true }).click();
  await expect(builder.getByRole("alert")).toBeVisible();
  await builder.getByRole("textbox", { name: "Step parameters", exact: true }).fill('{"value":"Hello APEIR"}');
  await builder.getByRole("button", { name: "Apply parameters", exact: true }).click();
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await builder.locator(".react-flow__node").nth(1).click();
  await builder.locator("summary").filter({ hasText: /^Data bindings/ }).click();
  await builder.getByLabel("Binding source", { exact: true }).selectOption("step:transform");
  await builder.getByLabel("Binding pointer", { exact: true }).fill("/value");
  await builder.getByRole("button", { name: "Bind input", exact: true }).click();
  await expect(builder.getByLabel("Step parameters", { exact: true })).toHaveValue("{}");
  const typedContract = { schema_version: 1, inputs: { value: { source: "step", step_id: "transform", pointer: "/value" } }, inputs_schema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] }, outputs_schema: { properties: { value: { type: "string" } }, required: ["value"] } };
  await builder.getByLabel("Step data bindings", { exact: true }).fill(JSON.stringify(typedContract));
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await expect(builder.getByRole("button", { name: "Add step", exact: true })).toBeDisabled();
  await builder.locator(".react-flow__pane").click({ position: { x: 400, y: 70 } });
  await page.keyboard.press("Delete");
  await expect(builder.locator(".react-flow__node")).toHaveCount(2);
  await expect(builder.getByLabel("Step data bindings", { exact: true })).toHaveValue(JSON.stringify(typedContract));
  await builder.getByRole("button", { name: "Apply parameters", exact: true }).click();
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await builder.locator("summary").filter({ hasText: /^Inputs & history/ }).click();
  await builder.getByLabel("Workflow inputs", { exact: true }).fill('{"z":{"second":2,"first":1},"a":[1,2]}');
  await builder.locator("summary").filter({ hasText: /^Inputs & history/ }).click();
  await builder.locator("summary").filter({ hasText: /^Draft/ }).click();
  const draftDownload = page.waitForEvent("download");
  await builder.getByRole("button", { name: "Save draft", exact: true }).click();
  const portableDraft = await draftDownload, draftPath = info.outputPath("workflow-draft.json"); await portableDraft.saveAs(draftPath);
  const savedDraft = JSON.parse(await readFile(draftPath, "utf8"));
  expect(savedDraft.definition.steps[1].depends_on).toEqual(["transform"]);
  expect(savedDraft.definition.steps[1].data_bindings).toEqual(typedContract);
  await builder.getByRole("textbox", { name: "Workflow ID", exact: true }).fill("unsaved.other");
  page.once("dialog", dialog => void dialog.accept());
  await builder.locator('input[type="file"]').setInputFiles(draftPath);
  await expect(builder.getByRole("textbox", { name: "Workflow ID", exact: true })).toHaveValue("studio.browser-real");
  const definitionDownload = page.waitForEvent("download");
  await builder.getByRole("button", { name: "Export definition", exact: true }).click();
  const exported = await definitionDownload, definitionPath = info.outputPath("workflow-definition.json"); await exported.saveAs(definitionPath);
  const definition = JSON.parse(await readFile(definitionPath, "utf8")); expect(definition).not.toHaveProperty("positions");
  const cli = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "workflow", "validate", definitionPath, "--json"], { cwd: runtimes[0].directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: runtimes[0].directory }, stdio: "ignore" });
  producers.push(cli); expect(await new Promise<number | null>((resolve, reject) => { cli.once("exit", resolve); cli.once("error", reject); })).toBe(0);

  await builder.getByRole("button", { name: "Register", exact: true }).click();
  await expect(builder.getByRole("alert")).toContainText("Approval:");
  await approveRecordedWorkflowProposal(builder);
  await builder.getByRole("button", { name: "Register", exact: true }).click();
  await expect(builder.getByRole("status")).toContainText("REGISTERED");
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  await builder.getByRole("button", { name: "Run", exact: true }).click();
  await expect(builder.getByRole("alert")).toContainText("Approval:");
  await approveRecordedWorkflowProposal(builder);
  await builder.getByRole("button", { name: "Run", exact: true }).click();
  await expect(builder.locator(".studio-workflow-result pre")).toContainText('"state": "completed"');
  await builder.getByText("Raw record / events", { exact: true }).click();
  const evidence = await builder.locator(".studio-workflow-result pre").textContent();
  expect(evidence).toContain("workflow.completed"); expect(evidence).toContain("Hello APEIR");
  const runId = JSON.parse(evidence!).run.run_id as string;
  const originalRecord = JSON.parse(evidence!);
  const consumerId = definition.steps[1].step_id;
  expect(originalRecord.run.outputs[consumerId].value).toBe("Hello APEIR");
  expect(originalRecord.step_bindings[consumerId].data_binding.params_digest).toMatch(/^[a-f0-9]{64}$/);
  await builder.getByText("Raw record / events", { exact: true }).click();
  await expect(builder.locator(".react-flow__node").first()).toContainText("completed");
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await expect.poll(async () => {
    const canvas = await builder.locator(".studio-workflow-canvas").boundingBox();
    const nodes = await builder.locator(".react-flow__node").evaluateAll(nodes => nodes.map(node => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom }; }));
    return !!canvas && nodes.every(rect => rect.x >= canvas.x && rect.y >= canvas.y && rect.right <= canvas.x + canvas.width && rect.bottom <= canvas.y + canvas.height);
  }).toBe(true);
  await builder.locator(".react-flow__node").nth(1).click();
  await builder.locator("summary").filter({ hasText: /^Data bindings/ }).click();
  await page.screenshot({ path: info.outputPath("workflow-real-runtime-source-browser.png"), fullPage: true });
  // Restart the actual owned CLI process against its original durable workspace.
  const originalRuntime = runtimes[0];
  const exited = new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("Original Runtime did not stop")), 5000);
    originalRuntime.process.once("exit", () => { clearTimeout(deadline); resolve(); });
  });
  originalRuntime.process.kill("SIGTERM"); await exited;
  const restarted = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "runtime-api", "start", "--port", new URL(originalRuntime.url).port], { cwd: resolve(".."), env: { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: originalRuntime.directory, NOUS_API_TOKEN: token }, stdio: "ignore" });
  restarted.on("error", () => {}); originalRuntime.process = restarted;
  await expect.poll(async () => { try { return (await fetch(`${originalRuntime.url}/api/v1/status`, { headers: { Authorization: `Bearer ${token}` } })).ok; } catch { return false; } }, { timeout: 10000 }).toBe(true);
  const unauthenticated = await fetch(`${originalRuntime.url}/api/v1/workflow`);
  expect(unauthenticated.status).toBe(401);
  const otherController = await fetch(`${runtimes[1].url}/api/v1/workflow/runs/${runId}`, { headers: { Authorization: `Bearer ${token}` } });
  expect((await otherController.json()).ok).toBe(false);
  await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("workflow");
  await page.getByRole("button", { name: "Workflow Builder", exact: true }).click();
  await builder.locator("summary").filter({ hasText: /^Inputs & history/ }).click();
  await page.getByRole("button", { name: new RegExp(runId) }).click();
  await expect(page.locator(".studio-workflow-result pre")).toContainText(runId);
  const recoveredRecord = JSON.parse((await page.locator(".studio-workflow-result pre").textContent())!);
  expect(recoveredRecord.step_bindings).toEqual(originalRecord.step_bindings);
  expect(recoveredRecord.run.outputs[consumerId].value).toBe("Hello APEIR");
  await expect(builder.locator(".react-flow__node")).toHaveCount(2);
  await expect(builder.locator(".react-flow__node").first()).toContainText("completed");
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  const mutations: string[] = [];
  page.on("request", request => { if (request.method() === "POST" && request.url().includes("/api/v1/workflow")) mutations.push(request.url()); });
  page.once("dialog", dialog => void dialog.dismiss());
  await builder.getByRole("button", { name: "New run", exact: true }).click();
  await expect(builder.locator(".studio-workflow-result pre")).toContainText(runId);
  page.once("dialog", dialog => void dialog.accept());
  await builder.getByRole("button", { name: "New run", exact: true }).click();
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  expect(mutations).toEqual([]);
  expect(errors).toEqual([]);
});

test("Workflow request template collects real inputs, waits for human authority and recovers its original graph", async ({ page }, info) => {
  await open(page);
  await revealView(page, "Workflow Builder");
  const builder = page.getByRole("region", { name: "Workflow Builder", exact: true });
  await builder.getByLabel("New Workflow", { exact: true }).click();
  await builder.getByRole("button", { name: /Review a request/ }).click();
  await expect(builder.locator(".react-flow__node")).toHaveCount(3);
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await builder.getByRole("textbox", { name: "Workflow ID", exact: true }).fill("studio.request-review");
  await builder.getByRole("textbox", { name: "request", exact: true }).fill("Review a two-file change before applying it.");
  const download = page.waitForEvent("download");
  await builder.getByRole("textbox", { name: "request", exact: true }).press("Control+s");
  const draftFile = await download, privateDraftPath = info.outputPath("request-review-draft.json");
  await draftFile.saveAs(privateDraftPath);
  expect(JSON.parse((JSON.parse(await readFile(privateDraftPath, "utf8"))).inputText)).toEqual({ request: "Review a two-file change before applying it." });
  await builder.getByRole("button", { name: "Validate", exact: true }).click();
  await expect(builder.getByRole("status")).toContainText("VALID");
  await builder.getByRole("button", { name: "Register", exact: true }).click();
  await expect(builder.getByRole("alert")).toContainText("Approval:");
  await approveRecordedWorkflowProposal(builder);
  await builder.getByRole("button", { name: "Register", exact: true }).click();
  await expect(builder.getByRole("status")).toContainText("REGISTERED");
  await builder.getByRole("button", { name: "Run", exact: true }).click();
  await expect(builder.getByRole("alert")).toContainText("Approval:");
  await approveRecordedWorkflowProposal(builder);
  await builder.getByRole("button", { name: "Run", exact: true }).click();
  await expect(builder.locator(".studio-workflow-result")).toContainText("waiting_approval");
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await expect(builder.getByRole("region", { name: "Step outputs" })).toContainText("Review a two-file change before applying it.");
  await builder.getByRole("button", { name: /Approve original step/ }).click();
  await expect(builder.getByRole("alert").filter({ hasText: "Human identity, permission or authority binding" })).toBeVisible();
  // The browser service token cannot impersonate a human or approve the step.
  await expect(builder.locator(".studio-workflow-result")).toContainText("waiting_approval");
  await builder.getByText("Raw record / events", { exact: true }).click();
  const original = JSON.parse((await builder.locator(".studio-workflow-result pre").textContent())!);
  expect(original.run.outputs.result).toBeUndefined();
  await page.reload();
  await revealView(page, "Workflow Builder");
  await builder.locator("summary").filter({ hasText: /^Inputs & history/ }).click();
  await builder.getByRole("button", { name: new RegExp(original.run.run_id) }).click();
  await expect(builder.locator(".react-flow__node")).toHaveCount(3);
  await expect(builder.getByRole("textbox", { name: "request", exact: true })).toHaveValue("Review a two-file change before applying it.");
  await expect(builder.locator(".studio-workflow-result")).toContainText("waiting_approval");
  await expect(builder.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await expect(builder.locator(".react-flow__node").last()).toContainText("pending");
  await builder.screenshot({ path: info.outputPath("workflow-request-review-source-browser.png") });
});

for (const profile of [
  { file: "nous.extension.json", panel: "System Monitor", widget: "Runtime Monitor", source: "runtime.status" },
  { file: "workflow-monitor.extension.json", panel: "Workflow Monitor", widget: "Workflow Summary", source: "workflow.summary" },
]) {
test(`Declarative UI extension uses public review and approval, real status, revocation and retained layout (${profile.panel})`, async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const acquired = await mkdtemp(join(tmpdir(), "apeir-external-widget-"));
  const manifestPath = join(acquired, "nous.extension.json");
  const original = JSON.parse(await readFile(resolve(`../examples/studio_system_monitor/${profile.file}`), "utf8"));
  await writeFile(manifestPath, JSON.stringify(original));
  const clientPath = join(acquired, "monitor_client.py");
  await writeFile(clientPath, await readFile(resolve("../examples/studio_system_monitor/monitor_client.py")));
  async function external(args: string[], directory = acquired) {
    const child = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", args, { cwd: directory, env: { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: runtimes[0].directory, NOUS_API_TOKEN: token }, stdio: ["ignore", "pipe", "pipe"] });
    producers.push(child); let stdout = "", stderr = "";
    child.stdout?.on("data", chunk => { stdout += String(chunk); }); child.stderr?.on("data", chunk => { stderr += String(chunk); });
    expect(await new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); }), stderr).toBe(0);
    return JSON.parse(stdout);
  }
  if (profile.source === "workflow.summary") {
    const definition = JSON.parse(await readFile(resolve("../examples/hello_workflow/workflow.json"), "utf8"));
    definition.workflow_id = "extension.monitor.reference";
    const definitionPath = join(acquired, "workflow.json"); await writeFile(definitionPath, JSON.stringify(definition));
    await external(["-m", "nous_runtime.cli.main", "--no-intelligence", "workflow", "register", definitionPath, "--json"], runtimes[0].directory);
    await external(["-m", "nous_runtime.cli.main", "--no-intelligence", "workflow", "run", definition.workflow_id, "--idempotency-key", "monitor-once", "--json"], runtimes[0].directory);
  }
  try {
    await open(page);
    await page.getByRole("button", { name: /Add panel/ }).click();
    await page.getByRole("textbox", { name: "Search panels" }).fill("Extensions");
    await page.getByRole("button", { name: "Extensions", exact: true }).click();
    const library = page.getByRole("region", { name: "Extensions", exact: true });
    await library.getByRole("tab", { name: "Discover", exact: true }).click();
    const manager = page.getByRole("region", { name: "UI Extensions", exact: true });
    async function approveAndRetry(buttonName: string) {
      if (buttonName === "Uninstall") page.once("dialog", dialog => void dialog.accept());
      await manager.getByRole("button", { name: buttonName, exact: true }).click();
      await expect(manager.getByRole("status").filter({ hasText: "NOUS_APPROVAL_REQUIRED" })).toBeVisible();
      const message = await manager.getByRole("status").filter({ hasText: "NOUS_APPROVAL_REQUIRED" }).textContent();
      const id = message?.match(/"approval_request_id":"([A-Za-z0-9_-]+)"/)?.[1]; expect(id).toBeTruthy();
      const child = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "approval", "approve", id!], { cwd: runtimes[0].directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: runtimes[0].directory }, stdio: "ignore" });
      producers.push(child);
      expect(await new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); })).toBe(0);
      if (buttonName === "Uninstall") page.once("dialog", dialog => void dialog.accept());
      await manager.getByRole("button", { name: buttonName, exact: true }).click();
      await expect(manager.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
    }
    await library.getByRole("tab", { name: "Discover", exact: true }).click();
    await manager.getByLabel("Import UI extension", { exact: true }).setInputFiles(manifestPath);
    await expect(manager.getByRole("button", { name: "Request install", exact: true })).toBeVisible();
    await approveAndRetry("Request install");
    await expect(manager.getByText("Disabled", { exact: true })).toBeVisible();
    await approveAndRetry("Enable");
    await expect(manager.getByText("Enabled", { exact: true })).toBeVisible();
    const response = await fetch(`${runtimes[0].url}/api/v1/studio/extensions`, { headers: { Authorization: `Bearer ${token}` } });
    const view = (await response.json()).data;
    const record = view.extensions.find((item: { extension_id: string }) => item.extension_id === original.extension_id);
    expect(record.authority).toBe("none"); expect(record.granted_capabilities).toEqual([]);
    const contract = await external([clientPath, "contract", "--endpoint", runtimes[0].url]);
    expect(contract.schema).toBe("apeir.studio-ui/v1");
    const sdkRead = await external([clientPath, "read", "--manifest", manifestPath, "--endpoint", runtimes[0].url]);
    expect(sdkRead.source).toBe(profile.source);
    if (profile.source === "workflow.summary") { expect(sdkRead.status).toBe("READY"); expect(sdkRead.values.runs_sampled).toBeGreaterThan(0); }
    const widgetType = record.contributions.find((item: { kind: string }) => item.kind === "widget").type;
    const unauthorized = await fetch(`${runtimes[0].url}/api/v1/studio/extensions`); expect(unauthorized.status).toBe(401);
    await page.getByRole("button", { name: /Add panel/ }).click();
    await page.getByRole("textbox", { name: "Search panels" }).fill(profile.panel);
    await page.getByRole("button", { name: profile.panel, exact: true }).click();
    await expect(page.getByRole("region", { name: profile.panel, exact: true }).getByText(profile.source === "runtime.status" ? "ONLINE" : "Recorded runs", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Add panel/ }).click();
    await page.getByRole("textbox", { name: "Search panels" }).fill("Dashboard");
    await page.getByRole("button", { name: "Dashboard", exact: true }).click();
    await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
    await page.getByRole("combobox", { name: "Widget type", exact: true }).selectOption(widgetType);
    await page.getByRole("button", { name: "Add widget", exact: true }).click();
    await expect(page.getByRole("region", { name: profile.widget, exact: true }).getByText(profile.source === "runtime.status" ? "ONLINE" : "Unknown", { exact: true })).toBeAttached();
    if (profile.source === "workflow.summary") await expect(page.getByRole("region", { name: profile.widget, exact: true }).getByText("Unknown", { exact: true })).toBeInViewport();
    await workspaceMenu(page); await page.getByRole("button", { name: "Save layout", exact: true }).click();
    const layout = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
    expect(layout).toContain(widgetType); expect(layout).not.toContain(record.digest); expect(layout).not.toContain(token);
    await page.screenshot({ path: info.outputPath("extension-runtime-dashboard-source-browser.png"), fullPage: true });
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Extensions" }).first().click();
    await approveAndRetry("Disable");
    const denied = await fetch(`${runtimes[0].url}/api/v1/studio/extensions/data?${new URLSearchParams({ component_type: widgetType, expected_digest: record.digest, source: profile.source })}`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await denied.json()).ok).toBe(false);
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Dashboard" }).first().click();
    await expect(page.getByRole("status").filter({ hasText: "DISABLED" })).toBeVisible();
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Extensions" }).first().click();
    await approveAndRetry("Enable");
    await writeFile(manifestPath, JSON.stringify({ ...original, description: "Conflicting same-version content" }));
    await library.getByRole("tab", { name: "Discover", exact: true }).click();
    await manager.getByLabel("Import UI extension", { exact: true }).setInputFiles(manifestPath);
    await expect(manager.getByRole("status").filter({ hasText: /immutable|different|version/ })).toBeVisible();
    await manager.getByRole("button", { name: "Cancel", exact: true }).click();
    await writeFile(manifestPath, JSON.stringify({ ...original, version: "1.1.0" }));
    await library.getByRole("tab", { name: "Discover", exact: true }).click();
    await manager.getByLabel("Import UI extension", { exact: true }).setInputFiles(manifestPath);
    await approveAndRetry("Request install");
    await expect(manager.getByText("Disabled", { exact: true })).toBeVisible();
    await approveAndRetry("Enable");
    await expect.poll(() => page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("apeir.studio.layout.v1") || "null");
      type Group = { selected?: number; component?: string; children?: Group[] };
      const selected = (node: Group): boolean => node.children?.[node.selected ?? 0]?.component === "extensions" || !!node.children?.some(selected);
      return !!saved?.layout && selected(saved.layout);
    })).toBe(true);
    const latestLayout = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
    const content = (raw: string | null) => JSON.parse(raw!, (key, value) => ["selected", "active"].includes(key) ? undefined : value);
    expect(content(latestLayout)).toEqual(content(layout));
    await page.reload(); await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"))).toBe(latestLayout);
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Extensions" }).first().click();
    await expect(manager.getByText(/1.1.0 · Interface/)).toBeVisible();
    async function switchController(index: number) {
      await page.getByRole("button", { name: /Add panel/ }).click();
      await page.getByRole("textbox", { name: "Search panels" }).fill("Operations Console");
      await page.getByRole("button", { name: "Operations Console", exact: true }).click();
      const console = page.getByRole("main", { name: "Operations console", exact: true });
      await console.getByText("Controller connection", { exact: true }).click();
      await console.getByRole("textbox", { name: "API URL" }).fill(runtimes[index].url);
      await console.getByLabel("Service session token", { exact: true }).fill(token);
      await console.getByRole("button", { name: "Connect", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Controller connection changed." })).toBeVisible();
    }
    await switchController(1);
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Dashboard" }).first().click();
    await expect(page.getByRole("status").filter({ hasText: "Missing Extension" })).toBeVisible();
    await switchController(0);
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Extensions" }).first().click();
    await expect(manager.getByText(/1.1.0 · Interface/)).toBeVisible();
    const runtime = runtimes[0];
    const exited = new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Original extension Runtime did not stop")), 5000);
      runtime.process.once("exit", () => { clearTimeout(deadline); resolve(); });
    });
    runtime.process.kill("SIGTERM"); await exited;
    runtime.process = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python", ["-m", "nous_runtime.cli.main", "--no-intelligence", "runtime-api", "start", "--port", new URL(runtime.url).port], { cwd: resolve(".."), env: { ...globalThis.process.env, NOUS_WORKSPACE_ROOT: runtime.directory, NOUS_API_TOKEN: token }, stdio: ["ignore", "pipe", "pipe"] });
    let restartDiagnostics = "";
    for (const output of [runtime.process.stdout, runtime.process.stderr]) output?.on("data", chunk => { restartDiagnostics = (restartDiagnostics + String(chunk)).slice(-8192); });
    runtime.process.on("error", error => { restartDiagnostics = error.message; });
    await expect.poll(async () => {
      if (runtime.process.exitCode !== null) throw new Error(`Original extension Runtime restart failed (${runtime.process.exitCode}): ${restartDiagnostics}`);
      try { return (await fetch(`${runtime.url}/api/v1/status`, { headers: { Authorization: `Bearer ${token}` } })).ok; } catch { return false; }
    }, { timeout: 10000 }).toBe(true);
    await library.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(manager.getByText(/1.1.0 · Interface/)).toBeVisible();
    if (profile.source === "workflow.summary") {
      const restored = await fetch(`${runtime.url}/api/v1/studio/extensions`, { headers: { Authorization: `Bearer ${token}` } });
      expect((await restored.json()).data.sources["workflow.summary"].values).toEqual(sdkRead.values);
    }
    await approveAndRetry("Uninstall");
    await page.locator(".flexlayout__tab_button").filter({ hasText: "Dashboard" }).first().click();
    await expect(page.getByRole("status").filter({ hasText: "Missing Extension" })).toBeVisible();
    const foreign = await fetch(`${runtimes[1].url}/api/v1/studio/extensions/data?${new URLSearchParams({ component_type: widgetType, expected_digest: record.digest, source: profile.source })}`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await foreign.json()).ok).toBe(false);
    expect(errors).toEqual([]);
  } finally { await rm(acquired, { recursive: true, force: true }); }
});

}

test("Empty Chat offers real setup panels without submitting work or losing a draft", async ({ page }) => {
  const mutations: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url());
  });
  await open(page);
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  await expect(chat.getByText("Loading conversation...", { exact: true })).toBeHidden();
  await chat.getByRole("textbox", { name: "Message", exact: true }).fill("Keep this unsent project question");
  await chat.getByRole("button", { name: "Connect a model", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Models", exact: true })).toBeVisible();
  await revealView(page, "Chat");
  await chat.getByRole("button", { name: "Open project files", exact: true }).click();
  await page.getByRole("button", { name: "example.py", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Code editor", exact: true })).toHaveValue("def add(a, b):\n    return a + b\n");
  await revealView(page, "Chat");
  await chat.getByRole("button", { name: "Open Workflow", exact: true }).click();
  await expect(page.getByRole("region", { name: "Workflow Builder", exact: true })).toBeVisible();
  await revealView(page, "Chat");
  await expect(chat.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Keep this unsent project question");
  expect(mutations).toEqual([]);
});

test("Studio opens the conversation workspace and manages existing windows without replay or draft loss", async ({ page }, info) => {
  const mutations: string[] = []; const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(page);
  const rail = page.getByRole("navigation", { name: "Studio panels", exact: true });
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeVisible();
  await expect(page.getByText("Loading conversation...", { exact: true })).toBeHidden();
  const prompt = page.getByRole("region", { name: "AI conversation", exact: true }).getByRole("textbox", { name: "Message", exact: true });
  expect((await prompt.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await expect(rail.getByRole("button", { name: "Develop", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Conversations", exact: true }).click();
  await expect(page.getByLabel("Conversation history", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Conversations", exact: true }).click();
  await page.getByRole("button", { name: /example.py/ }).click();
  const editor = page.getByRole("textbox", { name: "Code editor", exact: true });
  await expect(editor).toHaveValue("def add(a, b):\n    return a + b\n");
  await page.screenshot({ path: info.outputPath("studio-default-conversation-source.png"), fullPage: true });
  await prompt.fill("UNSENT_WINDOW_PROMPT");
  await editor.fill("UNSAVED_WINDOW_DRAFT");
  await page.locator(".flexlayout__tab_button").filter({ hasText: "Workspace Editor" }).first().dragTo(page.locator(".flexlayout__tab_button").filter({ hasText: "Chat" }).first());
  await expect(editor).toHaveValue("UNSAVED_WINDOW_DRAFT");
  // Snapping and maximizing are ordinary window actions; Edit layout remains off.
  await expect(page.getByRole("button", { name: "Customize Overview", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Arrange Workspace Editor", exact: true }).click();
  const windows = page.getByRole("menu", { name: "Window arrangement", exact: true });
  await expect(windows.getByRole("menuitem", { name: "Snap left", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(windows.getByRole("menuitem", { name: "Snap right", exact: true })).toBeFocused();
  await windows.getByRole("menuitem", { name: "Snap bottom", exact: true }).click();
  await expect(editor).toHaveValue("UNSAVED_WINDOW_DRAFT");
  await page.getByRole("button", { name: "Arrange Workspace Editor", exact: true }).click();
  await page.getByRole("menuitem", { name: "Maximize group", exact: true }).click();
  await expect(page.getByRole("button", { name: "Show all panels", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeHidden();
  // Navigation restores the obscured existing Chat, rather than adding duplicates.
  await revealView(page, "Chat");
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toHaveCount(1);
  await expect(prompt).toHaveValue("UNSENT_WINDOW_PROMPT");
  await expect(editor).toHaveValue("UNSAVED_WINDOW_DRAFT");
  await page.getByRole("button", { name: "Arrange Workspace Editor", exact: true }).click();
  await page.getByRole("menuitem", { name: "Close panel", exact: true }).click();
  await expect(page.getByText("Save or resolve this panel's draft", { exact: false })).toBeVisible();
  await expect(editor).toHaveValue("UNSAVED_WINDOW_DRAFT");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1") || "")).toContain('"component":"editor"');
  await expect.poll(() => page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1") || "")).toContain('"component":"chat"');
  const chatBounds = await page.getByRole("region", { name: "AI conversation", exact: true }).boundingBox();
  const editorBounds = await editor.boundingBox();
  expect(chatBounds!.y + chatBounds!.height).toBeLessThanOrEqual(editorBounds!.y);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("UNSAVED_WINDOW_DRAFT");
  await page.screenshot({ path: info.outputPath("studio-conversation-window-management-source.png"), fullPage: true });
  expect(mutations).toEqual([]); expect(errors).toEqual([]);
});

test("Studio recovers a dashboard-only or empty saved workspace without deleting its legacy layout", async ({ page }, info) => {
  const legacy = { schemaVersion: 1, kind: "workspace", name: "My dashboard", locale: "en", layout: { type: "row", id: "root", children: [{ type: "tabset", id: "main", maximized: true, children: [{ type: "tab", id: "overview", component: "dashboard", name: "Dashboard" }] }] } };
  await page.addInitScript(value => { if (!localStorage.getItem("apeir.studio.layout.v1")) localStorage.setItem("apeir.studio.layout.v1", JSON.stringify(value)); }, legacy);
  await open(page);
  await expect(page.getByRole("region", { name: "Dashboard builder" })).toBeVisible();
  await revealView(page, "Chat");
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem("apeir.studio.layout.v1") || "null")))).toContain('"id":"overview"');
  await expect.poll(() => page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem("apeir.studio.layout.v1") || "null")))).toContain('"component":"chat"');
  await page.reload();
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeVisible();
  // A valid imported v1 layout may have no tabsets at all; opening a panel repairs presentation only.
  const empty = { ...legacy, name: "Empty", layout: { type: "row", id: "root", children: [] } };
  await workspaceMenu(page);
  await page.getByLabel("Import Studio layout", { exact: true }).setInputFiles({ name: "empty.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(empty)) });
  await expect(page.getByRole("region", { name: "Empty workspace", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Start a conversation", exact: true }).click();
  await expect(page.getByRole("region", { name: "AI conversation", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("studio-recovered-empty-workspace-source.png"), fullPage: true });
});

test("Studio periodic reads do not overlap or continue while the document is hidden", async ({ page }, info) => {
  const periodic = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/tasks" && url.searchParams.get("limit") === "50";
  }, { timeout: 7000 });
  await open(page);
  // Observe a completed periodic read, so holding a bootstrap request cannot
  // accidentally prevent connected polling and make this assertion vacuous.
  await (await periodic).finished();
  let reads = 0, release!: () => void, settled!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const finished = new Promise<void>(resolve => { settled = resolve; });
  await page.route("**/api/v1/tasks?**", async route => {
    reads++;
    if (reads !== 1) { await route.continue(); return; }
    try { const original = await route.fetch(); await held; await route.fulfill({ response: original }); }
    finally { settled(); }
  });
  try {
    await expect.poll(() => reads, { timeout: 7000 }).toBe(1);
    // One subsequent five-second refresh period: a slow read must stay singular.
    await page.waitForTimeout(6000); expect(reads).toBe(1);
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
    release(); await finished;
    await page.waitForTimeout(6000); expect(reads).toBe(1);
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange")); });
    await expect.poll(() => reads).toBe(2);
    await writeFile(info.outputPath("overview-periodic-read-admission.json"), JSON.stringify({ scope: "Real Runtime HTTP with one held read and instrumented document visibility", held_read_repeated: false, hidden_periodic_task_reads: 0, fresh_read_on_visibility: true, backend_cancellation_claimed: false }, null, 2));
  } finally { release(); if (reads) await finished; }
});

test("Overview history and selected fields use the actual dated ledger and survive reload", async ({ page }, info) => {
  await open(page); const days: string[] = [];
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname === "/api/v1/usage" && url.searchParams.has("day")) days.push(url.searchParams.get("day")!); });
  const widgets = ["usage", "cache"].map((type, i) => ({ id: `history-${i}`, type, title: "", x: i * 6, y: 0, w: 6, h: 6, paused: false, presentation: { day: "2000-01-01", ...(type === "usage" ? { fields: ["tokens", "requests"] } : {}) } }));
  const layout = { schemaVersion: 1, kind: "dashboard", name: "Dated overview", locale: "en", layout: { type: "row", id: "r", children: [{ type: "tabset", id: "g", children: [{ type: "tab", id: "history", component: "dashboard", config: { schemaVersion: 2, mode: "standard", widgets } }] }] } };
  await page.getByLabel("Import Studio layout", { exact: true }).setInputFiles({ name: "dated.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(layout)) });
  await expect(page.getByText("2000-01-01 UTC · CostController", { exact: true })).toHaveCount(2);
  expect(days).toEqual(["2000-01-01"]);
  const usage = page.locator('[data-widget-id="history-0"]');
  expect(await usage.locator(".studio-usage-pairs dt").allTextContents()).toEqual(["Requests", "Token"]);
  await page.getByRole("button", { name: "Customize Overview", exact: true }).click();
  await page.getByRole("button", { name: "Settings Model Usage", exact: true }).click();
  await page.getByRole("checkbox", { name: "Usage field pending", exact: true }).check();
  await page.getByLabel("Usage UTC date", { exact: true }).fill("2000-01-02");
  await expect(usage.getByText("2000-01-02 UTC · CostController", { exact: true })).toBeVisible();
  expect(await usage.locator(".studio-usage-pairs dt").allTextContents()).toEqual(["Requests", "Token", "Pending"]);
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await dashboardMenu(page); await page.getByRole("button", { name: "Save dashboard", exact: true }).click();
  const saved = await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"));
  expect(saved).toContain('"day":"2000-01-02"'); expect(saved).toContain('"fields":["tokens","requests","pending"]'); expect(saved).not.toContain(token);
  await page.reload();
  await expect(page.locator('[data-widget-id="history-0"]').getByText("2000-01-02 UTC · CostController", { exact: true })).toBeVisible();
  await expect(page.locator('[data-widget-id="history-1"]').getByText("2000-01-01 UTC · CostController", { exact: true })).toBeVisible();
  await writeFile(info.outputPath("overview-history-source.json"), JSON.stringify({ scope: "Actual dated CostController API with no model receipts; not live Provider usage", dates: days, fields_saved: true, reload_restored: true, model_calls: 0, source: "existing /api/v1/usage" }, null, 2));
  await page.screenshot({ path: info.outputPath("overview-history-source.png"), fullPage: true });
});

test("Grouped Studio controls preserve bilingual Provider drafts and add real Workflow modules without executing", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const mutations: string[] = [], errors: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  page.on("pageerror", error => errors.push(error.message));
  await open(page);
  await changeLanguage(page, "zh");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("apeir.studio.layout.v1") || "{}").locale)).toBe("zh");
  await page.getByRole("button", { name: "添加面板", exact: true }).click();
  const library = page.getByRole("region", { name: "Panel library", exact: true });
  await expect(library.getByRole("button", { name: "模型", exact: true })).toBeHidden();
  await library.locator("summary").filter({ hasText: "资源" }).click();
  await library.getByRole("button", { name: "模型", exact: true }).click();
  const providers = page.getByRole("region", { name: "服务商设置", exact: true });
  await providers.getByRole("button", { name: "添加模型" }).click();
  await providers.getByLabel("协议模板", { exact: true }).selectOption("deepseek");
  await expect(providers.getByLabel("端点", { exact: true })).toBeHidden();
  await expect(providers.getByLabel("厂商模型 ID", { exact: true })).toHaveValue("deepseek-flash");
  await providers.getByLabel("厂商模型 ID", { exact: true }).fill("deepseek-v4-pro");
  await providers.getByLabel("凭据引用", { exact: true }).fill("env:FAKE_STUDIO_KEY");
  await providers.screenshot({ path: info.outputPath("models-essential-settings-zh-source.png") });
  await changeLanguage(page, "en");
  const english = page.getByRole("region", { name: "Provider settings", exact: true });
  await expect(english.getByLabel("Vendor model ID", { exact: true })).toHaveValue("deepseek-v4-pro");
  await expect(english.getByLabel("Credential reference", { exact: true })).toHaveValue("env:FAKE_STUDIO_KEY");
  await english.getByLabel("Credential reference", { exact: true }).fill("sk-FAKE-NOT-A-REAL-CREDENTIAL");
  await english.getByRole("button", { name: "Save Provider", exact: true }).click();
  await expect(english.getByRole("alert")).toContainText("reference");
  await expect(english.getByRole("alert")).not.toContainText("sk-FAKE");
  expect(mutations).toEqual([]);
  await english.getByRole("button", { name: "Cancel editing" }).click();
  await english.getByRole("button", { name: "Manage credentials" }).click();
  await expect(page.getByRole("button", { name: "Save key", exact: true })).toBeDisabled();
  await expect(page.getByRole("region", { name: "Application settings", exact: true }).getByRole("alert")).toContainText("desktop application");
  await closeSettings(page);
  await revealView(page, "Workflow Builder");
  const builder = page.getByRole("region", { name: "Workflow Builder", exact: true });
  await expect(builder.getByRole("button", { name: "Add step", exact: true })).toBeEnabled();
  await builder.locator(".react-flow__pane").click({ button: "right", position: { x: 180, y: 220 } });
  const menu = page.getByRole("menu", { name: "Add workflow module" });
  await expect(menu).toBeVisible();
  await builder.screenshot({ path: info.outputPath("workflow-module-context-menu-source.png") });
  await expect(menu.getByRole("menuitem", { name: /Command/ })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Value / transform", exact: true }).click();
  await expect(builder.locator(".react-flow__node")).toHaveCount(2);
  await expect(builder.getByLabel("Transform value", { exact: true })).toBeVisible();
  await expect(builder.getByLabel("Step parameters", { exact: true })).toBeHidden();
  await builder.getByLabel("Transform value", { exact: true }).fill("readable-value");
  await builder.locator(".react-flow__pane").click({ button: "right", position: { x: 180, y: 220 } });
  await expect(menu).toBeFocused();
  expect(await menu.getByRole("menuitem").evaluateAll(items => items.every(item => (item as HTMLButtonElement).disabled))).toBe(true);
  await page.keyboard.press("Escape"); await expect(menu).toBeHidden();
  await expect(builder.getByLabel("Transform value", { exact: true })).toHaveValue("readable-value");
  await builder.getByRole("button", { name: "Apply parameters", exact: true }).click();
  await builder.getByRole("button", { name: "Validate", exact: true }).click();
  await expect(builder.getByRole("status")).toContainText("VALID");
  await builder.getByLabel("Workflow canvas", { exact: true }).focus(); await page.keyboard.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Value / transform", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Condition check", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(menu).toBeHidden();
  await expect(builder.getByLabel("Workflow canvas", { exact: true })).toBeFocused();
  await changeLanguage(page, "zh");
  await builder.getByRole("button", { name: "验证", exact: true }).click();
  await builder.screenshot({ path: info.outputPath("workflow-grouped-controls-zh-source.png") });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("apeir.studio.layout.v1") || "{}").locale)).toBe("zh");
  await expect.poll(() => mutations.length).toBe(2);
  expect(mutations.map(url => new URL(url).pathname)).toEqual(["/api/v1/workflow/validate", "/api/v1/workflow/validate"]); expect(errors).toEqual([]);
  await info.attach("progressive-controls-scope", { body: JSON.stringify({ runtime: "real authenticated model-disabled Runtime", workflow_execution_requests: 0, validation_requests: 2, inference_calls: 0, bilingual_draft_preserved: true, raw_key_rejected: true, keyboard_context_menu: true, native_install: "NOT_RUN" }), contentType: "application/json" });
});

test("Settings and bounded splitters preserve original panel drafts and restore wide-screen geometry", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const mutations: string[] = [], errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(new URL(request.url()).pathname); });
  await open(page);
  await page.getByRole("button", { name: /example.py/ }).click();
  const editor = page.getByRole("textbox", { name: "Code editor", exact: true });
  const original = await editor.inputValue();
  await editor.fill("UNSAVED_BOUNDED_SPLIT_DRAFT");
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  const prompt = chat.getByRole("textbox");
  await prompt.fill("UNSENT_BOUNDED_SPLIT_PROMPT");
  await expect(page.getByLabel("Studio language", { exact: true })).toBeHidden();
  await changeLanguage(page, "zh");
  await changeTheme(page, "dark");
  await settings(page);
  await page.screenshot({ path: info.outputPath("studio-settings-zh-source.png"), animations: "disabled" });
  await closeSettings(page);
  await changeLanguage(page, "en");
  await expect(editor).toHaveValue("UNSAVED_BOUNDED_SPLIT_DRAFT");
  await expect(prompt).toHaveValue("UNSENT_BOUNDED_SPLIT_PROMPT");
  const chatHost = page.locator(".studio-panel-host").filter({ has: chat });
  const editorHost = page.locator(".studio-panel-host").filter({ has: editor });
  for (const x of [0, 1500]) {
    const divider = await page.locator(".studio-dock .flexlayout__splitter").first().boundingBox();
    if (!divider) throw new Error("Expected the real docking splitter");
    await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await page.mouse.down(); await page.mouse.move(x, divider.y + divider.height / 2, { steps: 8 }); await page.mouse.up();
    await expect.poll(async () => Math.round((await chatHost.boundingBox())?.width || 0)).toBeGreaterThanOrEqual(320);
    await expect.poll(async () => Math.round((await editorHost.boundingBox())?.width || 0)).toBeGreaterThanOrEqual(380);
  }
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("apeir.studio.layout.v1"))).toBe(true);
  const geometry = () => page.evaluate(() => {
    const root = JSON.parse(localStorage.getItem("apeir.studio.layout.v1")!).layout;
    return root.children.map((group: { id: string; weight: number }) => [group.id, group.weight]);
  });
  await page.keyboard.press("Control+Alt+s");
  const wide = await geometry();
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(page.locator(".studio-compact-label")).toBeVisible();
  await revealView(page, "Workspace Editor");
  await expect(editor).toHaveValue("UNSAVED_BOUNDED_SPLIT_DRAFT");
  await revealView(page, "Chat");
  await expect(prompt).toHaveValue("UNSENT_BOUNDED_SPLIT_PROMPT");
  await expect(chat).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press("Control+Alt+s");
  expect(await geometry()).toEqual(wide);
  expect(await page.evaluate(() => localStorage.getItem("apeir.studio.layout.v1"))).not.toContain('"maximized":true');
  await page.screenshot({ path: info.outputPath("studio-compact-navigation-source.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".studio-compact-label")).toHaveCount(0);
  await expect(editor).toBeVisible(); await expect(chat).toBeVisible();
  await expect(editor).toHaveValue("UNSAVED_BOUNDED_SPLIT_DRAFT");
  await expect(prompt).toHaveValue("UNSENT_BOUNDED_SPLIT_PROMPT");
  await editor.fill(original); await prompt.fill("");
  await page.reload(); await expect(chat).toBeVisible();
  await expect(page.getByRole("button", { name: "Create file", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "example.py", exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue(original);
  expect(await geometry()).toEqual(wide);
  expect(mutations).toEqual([]); expect(errors).toEqual([]);
  await info.attach("bounded-layout-scope", { body: JSON.stringify({ runtime: "actual authenticated model-disabled API", settings_preserved_drafts: true, actual_splitter_limits: [320, 380], compact_did_not_replace_layout: true, mutations, native_gui: "NOT_RUN" }), contentType: "application/json" });
});

test("Settings lists saved model connections and preserves them after reload without inference", async ({ page }, info) => {
  const inference: string[] = [];
  page.on("request", request => { if (/\/api\/.*(?:inference|models?.*test|providers?.*test)/.test(request.url()) && request.method() === "POST") inference.push(request.url()); });
  await open(page);
  const dialog = await settings(page);
  await dialog.getByRole("tab", { name: "Models & credentials", exact: true }).click();
  const connections = dialog.getByRole("region", { name: "Provider settings", exact: true });
  await expect(connections.getByRole("table", { name: "Registered models" })).toBeVisible();
  await connections.getByRole("button", { name: "Add model", exact: true }).click();
  await connections.getByLabel("Protocol template", { exact: true }).selectOption("openai_compatible");
  await connections.getByLabel("Provider ID", { exact: true }).fill("settings-quickstart");
  await connections.getByLabel("Name", { exact: true }).fill("Settings reference");
  await connections.getByLabel("Endpoint", { exact: true }).fill("http://127.0.0.1:9/v1");
  await connections.getByLabel("Vendor model ID", { exact: true }).fill("settings-model-demo");
  await connections.getByRole("checkbox", { name: "This model supports tool calling" }).check();
  await connections.getByRole("button", { name: "Save Provider", exact: true }).click();
  await expect(connections.getByRole("button", { name: "Edit settings-quickstart" })).toBeVisible();
  await expect(connections.getByText("settings-model-demo · http://127.0.0.1:9/v1")).toBeVisible();
  await dialog.locator(".app-settings-body > main").evaluate(element => { element.scrollTop = 0; });
  await connections.screenshot({ path: info.outputPath("settings-model-connections-source.png") });
  await closeSettings(page);
  await page.reload();
  await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  const reopened = await settings(page);
  await reopened.getByRole("tab", { name: "Models & credentials", exact: true }).click();
  const saved = reopened.getByRole("region", { name: "Provider settings", exact: true });
  await expect(saved.getByRole("button", { name: "Edit settings-quickstart" })).toBeVisible();
  const configuration = JSON.parse(await readFile(join(runtimes[0].directory, ".nous", "providers.json"), "utf8"));
  expect(configuration["settings-quickstart"].model).toBe("settings-model-demo");
  expect(configuration["settings-quickstart"].credential_ref).toBe("");
  expect(configuration["settings-quickstart"].capability_mapping).toContain("model.tool");
  await saved.getByRole("button", { name: "Edit settings-quickstart" }).click();
  await saved.getByText("Connection settings", { exact: true }).click();
  const tools = saved.getByRole("checkbox", { name: "This model supports tool calling" });
  await expect(tools).toBeChecked();
  await tools.uncheck();
  await saved.getByRole("button", { name: "Save Provider", exact: true }).click();
  await expect(saved.getByRole("button", { name: "Edit settings-quickstart" })).toBeVisible();
  const updated = JSON.parse(await readFile(join(runtimes[0].directory, ".nous", "providers.json"), "utf8"));
  expect(updated["settings-quickstart"].capability_mapping).not.toContain("model.tool");
  expect(inference).toEqual([]);
  await info.attach("settings-model-connection-acceptance", { body: JSON.stringify({ scope: "actual model-disabled Runtime HTTP and Chromium; not native credential or live inference qualification", configured_model: "settings-model-demo", saved_profile: true, reload_restored: true, tool_calling_can_be_removed: true, inference_requests: inference.length, kernel_traversed: false }), contentType: "application/json" });
});

test("Remember me reviews explicit suggestions and persists local controls", async ({ page }, info) => {
  const sentence = "Prefer small test fixtures.";
  await open(page);
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill(`Remember: ${sentence}`);
  await composer.press("Enter");
  const preview = page.getByRole("region", { name: "Memory preview", exact: true });
  await expect(preview.getByText(sentence, { exact: true })).toBeVisible();
  await preview.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByText("Saved to Remember me.", { exact: true })).toBeVisible();

  async function memorySettings() {
    const dialog = await settings(page);
    await dialog.getByRole("tab", { name: "Remember me", exact: true }).click();
    return dialog.getByRole("tabpanel", { name: "Remember me", exact: true });
  }
  const memory = await memorySettings();
  const enabled = memory.getByRole("checkbox", { name: "Use saved memory in model requests" });
  await expect(memory.getByRole("article").filter({ hasText: sentence })).toBeVisible();
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  await expect(enabled).toBeChecked();
  await page.screenshot({ path: info.outputPath("remember-me-source.png"), animations: "disabled" });
  await closeSettings(page);
  await page.reload();
  await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
  const reopened = await memorySettings();
  const entry = reopened.getByRole("article").filter({ hasText: sentence });
  await expect(reopened.getByRole("checkbox", { name: "Use saved memory in model requests" })).toBeChecked();
  await entry.getByRole("button", { name: "Remove", exact: true }).click();
  await entry.getByRole("button", { name: "Confirm removal", exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(reopened.getByText("No matching memories", { exact: true })).toBeVisible();
  const restored = reopened.getByRole("checkbox", { name: "Use saved memory in model requests" });
  await restored.click();
  await expect(restored).not.toBeChecked();
});

test("Quick model connection stores only the credential reference in the real Runtime", async ({ page }) => {
  const secret = "fixture-only-quick-model-key";
  const requests: Array<{ path: string; body: string }> = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.startsWith("/api/")) {
      requests.push({ path, body: request.postData() || "" });
    }
  });
  await open(page);
  await page.getByRole("button", { name: /Add panel/ }).click();
  await page.getByRole("textbox", { name: "Search panels" }).fill("Models");
  await page.getByRole("button", { name: "Models", exact: true }).click();
  const models = page.getByRole("region", { name: "Provider settings", exact: true });
  const addModel = models.getByRole("button", { name: "Add model", exact: true });
  await expect(addModel).toBeEnabled();

  // Exercise the host contract in Chromium. Windows Credential Manager is
  // covered separately on the native host.
  await page.evaluate(({ endpoint, session, fakeKey }) => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {
      invoke: async (command: string, args?: { environmentName?: string; secret?: string }) => {
        if (command === "get_runtime_process_status") return { endpoint, ready: true, session_available: true };
        if (command === "list_provider_credentials") return [];
        if (command === "store_provider_credential" && args?.environmentName === "OPENAI_API_KEY" && args.secret === fakeKey) {
          return session;
        }
        throw new Error("Unexpected native credential fixture call");
      },
    } });
  }, { endpoint: runtimes[0].url, session: token, fakeKey: secret });
  await addModel.click();
  await models.getByLabel("Model service", { exact: true }).selectOption("openai");
  await models.getByRole("button", { name: "Continue", exact: true }).click();
  const dialog = page.getByRole("region", { name: "Application settings", exact: true });
  await expect(dialog.getByLabel("Model ID", { exact: true })).toHaveValue("gpt-4o-mini");
  await dialog.getByLabel("Provider credential", { exact: true }).fill(secret);
  await dialog.getByRole("button", { name: "Connect model", exact: true }).click();
  await expect(dialog.getByText("Model added. Select it in Chat.", { exact: true })).toBeVisible();
  const configuration = await readFile(join(runtimes[0].directory, ".nous", "providers.json"), "utf8");
  expect(Object.values(JSON.parse(configuration))).toContainEqual(expect.objectContaining({
    model: "gpt-4o-mini", credential_ref: "env:OPENAI_API_KEY",
  }));
  expect(configuration).not.toContain(secret);
  expect(requests.filter(request => request.path === "/api/v1/providers")).toHaveLength(1);
  expect(requests.filter(request => /(?:model|provider).*test/.test(request.path))).toHaveLength(0);
  expect(JSON.stringify(requests)).not.toContain(secret);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(secret);
});

// Browser UI + actual HTTP Runtime; native commands below are explicitly host fixtures.
test("First-use opens the actual workspace once, defers models and respects reduced-motion entry", async ({ page }, info) => {
  const mutations: string[] = [];
  page.on("request", request => { if (request.method() === "POST") mutations.push(new URL(request.url()).pathname); });
  await page.emulateMedia({ reducedMotion: "reduce" });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/status", async route => { await held; await route.continue(); }, { times: 1 });
  await page.addInitScript(({ url, token, workspace }) => {
    sessionStorage.setItem("nous_server_url", url); sessionStorage.setItem("nous_server_token", token);
    localStorage.setItem("apeir.locale", "en");
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {
      invoke: async (command: string, args?: { path?: string }) => {
        if (command === "get_runtime_process_status") return { endpoint: url, ready: true, session_available: true };
        if (command === "init_app_config") return null;
        if (command === "get_default_workspace_path") return workspace;
        if (command === "load_runtime_session_token") return token;
        // Bootstrap may ensure its existing directory; this fixture creates no files.
        if (command === "create_default_workspace" && args?.path === workspace) return workspace;
        throw new Error(`Unqualified native operation refused: ${command}`);
      },
    } });
  }, { url: runtimes[0].url, token, workspace: runtimes[0].directory });
  try {
    await page.goto("/");
    await expect(page.getByRole("status")).toHaveText("Opening your workspace…");
    await expect(page.getByText("Checking Runtime API...", { exact: true })).not.toBeVisible();
    expect(await page.locator(".app-mark-left").evaluate(node => getComputedStyle(node).animationName)).toBe("none");
    await page.screenshot({ path: info.outputPath("quiet-startup-source-host-contract.png") });
    release();
    const setup = page.getByRole("region", { name: "First-use setup" });
    await expect(setup.getByRole("button", { name: "Open Studio" })).toBeEnabled();
    await expect(setup.getByRole("heading", { name: "Model Provider" })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("one-page-first-use-source-host-contract.png") });
    const favicon = await page.locator('link[rel="icon"]').getAttribute("href");
    const icon = await page.request.get(new URL(favicon!, page.url()).toString());
    expect(icon.ok()).toBe(true); expect(await icon.text()).toContain('fill="#ece8df"');
    await setup.getByRole("combobox", { name: "Language" }).selectOption("zh-CN");
    await page.setViewportSize({ width: 900, height: 600 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect(page.getByRole("button", { name: "进入 Studio" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "进入 Studio" })).toBeInViewport();
    const contrasts = await page.getByRole("region", { name: "首次使用设置" }).evaluate(region => {
      const luminance = (color: string) => {
        const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
          const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      };
      return [...region.querySelectorAll("button")].filter(button => button.checkVisibility()).map(button => {
        const style = getComputedStyle(button); const foreground = luminance(style.color), background = luminance(style.backgroundColor);
        return { label: button.textContent, ratio: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05), transition: style.transitionDuration };
      });
    });
    for (const value of contrasts) { expect(value.ratio, value.label || "button").toBeGreaterThanOrEqual(4.5); expect(value.transition).toBe("0s"); }
    await info.attach("first-use-dark-contrast", { body: JSON.stringify(contrasts), contentType: "application/json" });
    await page.screenshot({ path: info.outputPath("first-use-zh-dark-small-source-host-contract.png") });
    await page.getByRole("combobox", { name: "语言" }).selectOption("en");
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await expect(setup.getByRole("button", { name: "Open Studio" })).toBeEnabled();
    await setup.getByRole("button", { name: "Open Studio" }).click();
    await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
    await expect(page.locator(".studio-entrance-mask")).toBeHidden();
    const frameContrast = await page.locator(".studio-entrance-mask path").evaluateAll(paths => {
      const luminance = (color: string) => {
        const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
          const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      };
      return paths.map(path => {
        const foreground = luminance(getComputedStyle(path).fill);
        const background = luminance(getComputedStyle(path.closest(".studio-entrance-mask")!).backgroundColor);
        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
      });
    });
    expect(frameContrast).toHaveLength(2);
    for (const ratio of frameContrast) expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(await page.evaluate(() => localStorage.getItem("nous_workspace_path"))).toBe(runtimes[0].directory);
    expect(mutations).toEqual([]);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await page.reload();
    await expect(page.getByRole("region", { name: "APEIR Studio", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "First-use setup" })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("paper-mark-studio-source-host-contract.png") });
    await info.attach("first-use-scope", { body: JSON.stringify({ runtime: "actual authenticated model-disabled HTTP Runtime", native_ipc: "explicit fixture; existing directory only", native_installation: "NOT_RUN", model_inference: "NOT_RUN", runtime_mutations: mutations.length, workspace: "original owned test workspace", reduced_motion: true, setup_restored_after_reload: false }), contentType: "application/json" });
  } finally { release(); }
});


test("Studio uses one Chat for saved file context, protects drafts and keeps the editor at its own scroll position", async ({ page }, info) => {
  const mutations: string[] = []; const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) mutations.push(request.url()); });
  await open(page);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "example.py", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "example.py", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Code editor" })).toHaveValue(/def add/);
  await expect(page.getByRole("textbox", { name: "Code editor" })).toBeInViewport();
  await page.getByRole("button", { name: "Discuss saved file", exact: true }).click();
  const chat = page.getByRole("region", { name: "AI conversation", exact: true });
  await expect(chat.getByLabel("Selected workspace reference")).toContainText("example.py");
  await expect(chat.getByRole("combobox", { name: "Mode", exact: true })).toHaveValue("read_only");
  const draft = chat.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Preserve this original draft");
  if (!(await page.locator(".developer-file-browser > details").evaluate(node => (node as HTMLDetailsElement).open))) await page.locator(".developer-file-browser > details > summary").click();
  await page.getByText("Workspace settings · read-only", { exact: true }).click();
  await page.getByRole("button", { name: "workspace.json", exact: true }).click();
  await expect(page.getByLabel("Code editor", { exact: true })).toHaveAttribute("readonly", "");
  await page.getByRole("button", { name: "Discuss saved file", exact: true }).click();
  await expect(page.getByText("Send or clear the current draft before changing its context.")).toBeVisible();
  await expect(draft).toHaveValue("Preserve this original draft");
  await expect(chat.getByLabel("Selected workspace reference")).toContainText("example.py");
  await draft.fill("");
  await page.getByRole("button", { name: "Discuss saved file", exact: true }).click();
  await expect(chat.getByLabel("Selected workspace reference")).toContainText("workspace.json");
  await changeLanguage(page, "zh");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(1);
  await expect(page.getByLabel("Selected workspace reference")).toContainText("workspace.json");
  expect(mutations).toEqual([]); expect(errors).toEqual([]);
  await info.attach("single-chat-scope", { body: JSON.stringify({ real_http: true, model_disabled: true, model_calls: 0, mutations, native_installation: false }), contentType: "application/json" });
});

test("Focused engineering layout puts content first and keeps setup, details and drafts separate", async ({ page }, info) => {
  const writes: string[] = [], errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().includes("/api/") && !["GET", "OPTIONS"].includes(request.method())) writes.push(new URL(request.url()).pathname); });
  await open(page);
  await expect(page.locator(".studio-section-tabs")).toHaveCount(0);
  await page.getByRole("button", { name: /example.py/ }).click();
  const editor = page.getByRole("textbox", { name: "Code editor", exact: true });
  const original = await editor.inputValue();
  const geometry = await editor.boundingBox();
  expect(geometry!.y).toBeLessThan(260);
  expect(geometry!.height).toBeGreaterThanOrEqual(200);
  const toolbar = page.locator(".developer-toolbar");
  await toolbar.getByText("View", { exact: true }).click();
  await expect(toolbar.getByLabel("Editor font size", { exact: true })).toBeVisible();
  expect(await toolbar.getByRole("checkbox", { name: "Persisted activity" }).evaluate(node => getComputedStyle(node).accentColor)).toBe("rgb(52, 55, 61)");
  await toolbar.getByText("Project details", { exact: true }).click();
  await expect(toolbar.getByLabel("Editor font size", { exact: true })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(toolbar.getByText("Project details", { exact: true })).toBeFocused();
  await editor.fill("UNSAVED_FOCUSED_EDITOR");
  await settings(page);
  await page.getByRole("tab", { name: "Models & credentials", exact: true }).click();
  const connections = page.getByRole("region", { name: "Provider settings", exact: true });
  await connections.getByRole("button", { name: "Add model", exact: true }).click();
  await expect(connections.getByRole("form", { name: "New connection", exact: true })).toBeVisible();
  await expect(connections.getByRole("table", { name: "Registered models", exact: true })).toBeHidden();
  await expect(connections.getByRole("button", { name: "Run inference test", exact: true })).toBeHidden();
  await connections.getByLabel("Protocol template", { exact: true }).selectOption("deepseek");
  await connections.getByLabel("Vendor model ID", { exact: true }).fill("unsaved-explicit-model");
  await page.getByRole("tab", { name: "General", exact: true }).click();
  await page.getByLabel("Studio language", { exact: true }).selectOption("zh");
  await page.getByRole("tab", { name: "模型与凭据", exact: true }).click();
  await expect(page.getByRole("form", { name: "新建连接", exact: true }).getByLabel("厂商模型 ID", { exact: true })).toHaveValue("unsaved-explicit-model");
  await page.screenshot({ path: info.outputPath("focused-model-setup-source.png"), animations: "disabled" });
  await page.getByRole("button", { name: "取消编辑", exact: true }).click();
  await expect(page.getByRole("table", { name: "已注册模型", exact: true })).toBeVisible();
  await closeSettings(page);
  await expect(editor).toHaveValue("UNSAVED_FOCUSED_EDITOR");
  await expect(page.getByRole("region", { name: "任务", exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "工作台面板", exact: true }).getByRole("button", { name: "运行", exact: true }).click();
  const tasks = page.getByRole("region", { name: "任务", exact: true });
  await expect(tasks.getByRole("heading", { name: "任务", exact: true })).toBeVisible();
  const editorHost = page.locator(".studio-panel-host").filter({ has: editor });
  expect((await tasks.boundingBox())!.y).toBeGreaterThanOrEqual((await editorHost.boundingBox())!.y + (await editorHost.boundingBox())!.height);
  await expect(editor).toHaveValue("UNSAVED_FOCUSED_EDITOR");
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--nous-accent").trim());
  expect(accent).toBe("#34373D");
  await page.screenshot({ path: info.outputPath("focused-engineering-source.png"), animations: "disabled" });
  await editor.fill(original);
  expect(writes).toEqual([]); expect(errors).toEqual([]);
});

test("Resize, panel switching and a keyboard save review preserve the original editor", async ({ page }, info) => {
  await open(page);
  await changeLanguage(page, "zh");
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/workspace/write")) writes.push(request.url());
  });
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  const editor = page.getByLabel("Code editor", { exact: true });
  await expect(editor).toBeFocused();
  await editor.fill("print('hello')\n");
  for (const width of [980, 640, 480, 800, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await expect(editor).toHaveValue("print('hello')\n");
  const dock = page.locator(".studio-dock");
  const before = await dock.boundingBox();
  await page.getByRole("button", { name: "所有面板", exact: true }).click();
  const picker = page.getByRole("region", { name: "Panel library" });
  await expect(picker).toBeVisible();
  expect(await dock.boundingBox()).toEqual(before);
  expect((await picker.boundingBox())!.width).toBeLessThanOrEqual(350);
  await page.screenshot({ path: info.outputPath("studio-panel-switch.png") });
  await picker.getByRole("textbox").fill("项目文件");
  await picker.getByRole("button", { name: "项目文件" }).click();
  await expect(picker).toBeHidden();
  await expect(editor).toHaveCount(1);
  await editor.press("Control+s");
  await expect(page.getByRole("button", { name: "确认保存" })).toBeInViewport();
  await expect(page.locator(".editor-review")).toContainText("+print('hello')");
  await page.screenshot({ path: info.outputPath("studio-save-review.png") });
  await page.getByRole("button", { name: "返回编辑" }).click();
  await expect(editor).toHaveValue("print('hello')\n");
  const panels = page.getByRole("button", { name: "所有面板", exact: true });
  await panels.click();
  await editor.click();
  await expect(picker).toBeHidden();
  await panels.click();
  await picker.getByRole("textbox").fill("操作控制台");
  await picker.getByRole("button", { name: "操作控制台" }).click();
  const consoleView = page.getByRole("main", { name: "Operations console" });
  await expect(consoleView.getByRole("combobox", { name: "工作区资源" })).toBeVisible();
  await expect(consoleView.getByRole("button", { name: "刷新", exact: true })).toBeEnabled();
  await expect(consoleView.getByRole("heading", { name: "执行与现实" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("studio-console.png") });
  await panels.click();
  await picker.getByRole("textbox").fill("工作区编辑");
  await picker.getByRole("button", { name: "工作区编辑" }).click();
  await expect(editor).toHaveValue("print('hello')\n");
  expect(writes).toEqual([]);
});

test("External owner approval unlocks review without automatically writing the draft", async ({ page }) => {
  const { directory, url } = runtimes[1];
  await open(page, url);
  const path = join(directory, "example.py");
  const original = await readFile(path, "utf8");
  const updated = original + "# user edit\n";
  await page.getByRole("button", { name: "example.py", exact: true }).click();
  const editor = page.getByLabel("Code editor", { exact: true });
  await expect(editor).toHaveValue(original);
  await editor.fill(updated);
  await editor.press("Control+s");
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/workspace/write")) writes.push(request.postData()!);
  });
  await page.getByRole("button", { name: "Save atomically" }).click();
  const approval = page.getByLabel("Workbench approval", { exact: true });
  const requestId = await approval.locator("code").textContent();
  expect(requestId).toBeTruthy();
  const check = approval.getByRole("button", { name: "Check approval" });
  await check.click();
  await expect(page.getByText(/Still waiting for a human decision/)).toBeVisible();
  const owner = spawn(globalThis.process.env.APEIR_TEST_PYTHON || "python",
    ["-m", "nous_runtime.cli.main", "--no-intelligence", "approval", "approve", requestId!], {
      cwd: directory, env: { ...globalThis.process.env, PYTHONPATH: resolve(".."), NOUS_WORKSPACE_ROOT: directory }, stdio: "ignore",
    });
  producers.push(owner);
  expect(await new Promise<number | null>((resolve, reject) => { owner.once("exit", resolve); owner.once("error", reject); })).toBe(0);
  await check.click();
  await expect(approval).toBeHidden();
  expect(await readFile(path, "utf8")).toBe(original);
  expect(writes).toHaveLength(1);
  await expect(editor).toHaveValue(updated);
  await editor.press("Control+s");
  await page.getByRole("button", { name: "Save atomically" }).click();
  await expect.poll(() => readFile(path, "utf8")).toBe(updated);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toBe(writes[0]);
});
