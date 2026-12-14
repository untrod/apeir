# Models and Providers

Configure an existing cloud API or local inference service, then deliberately
test a registered model. Local and cloud profiles can coexist; configuration,
endpoint reachability, inference and tool support are separate checks.

## Configure

1. Open **Settings → Models & credentials → Models** and choose **Add model**.
   **Models → Connections** in the workspace provides the same controls.
2. In the Windows desktop app, choose your service. For a service with a
   built-in endpoint, choose **Continue** if this is your first key, or
   **Enter a new key** to add another. Choose the model ID, paste your key and
   click **Connect model**. Studio securely stores the key, reconnects the
   local Runtime and submits the model connection for registration.
3. Select the registered model from the Chat composer. **Run inference test**
   is available in Models when you want a separate check. Saving a connection
   uses no model tokens. For a saved key, a custom endpoint or a running
   Ollama service, use the connection form. Ollama needs its locally installed
   model ID and typically no API key.

A second model on the same service gets a separate connection ID automatically.
Its selected protocol remains explicit. A key from a different service is never
selected automatically; choose the intended saved key. Adding a connection cannot overwrite
one created by another client; edit the existing profile instead.

You can choose **Configure model later** in the native wizard. It preserves
saved profiles and makes no inference. A Runtime started with
`--no-intelligence` cannot infer after saving a profile; restart in normal mode
with the required authenticated Kernel before a production model test.

For a new cloud key, open **API keys**, select its Provider, paste the key and
choose **Save key** once. The credential name is supplied automatically; change
it under **Credential name (advanced)** only if needed. An existing name gets a
new suffix when adding another key; choose **Update** to replace a saved value.
The key stays in Windows Credential Manager. This requires the native desktop
connected to its own local Runtime; a remote Controller cannot manage this
computer’s keys.

Saving or removing a local key restarts Runtime. Save or cancel drafts in other
panels first. Studio shows progress, blocks duplicate submission and keeps the
settings page on its current tab after a verified restart. Navigation is briefly
locked during the admitted restart so a new configuration draft cannot be lost. If reconnection is unconfirmed,
inspect saved keys and Runtime diagnostics before attempting another operation.
There is no automatic retry.

When saving a key directly from the **API keys** tab, **Continue to Models**
opens the connection form with that verified reference. If the quick connection
needs approval or its registration is uncertain, Studio points to the original
approval or asks you to check the model list before submitting again.
**Registered models** lists actual Runtime model identities; **Saved connections**
lists editable profiles. Saving a key alone does not register a model. Until an
explicit test returns, a registered model is shown as **Not tested**. A test
result shows the actual response, latency and available usage; reported Provider
health is shown separately.

Manual references such as `env:DEEPSEEK_API_KEY` remain supported. Use the exact
variable-name case configured on the Controller host. The form rejects raw keys
before any configuration request. Browser Studio uses its Controller host’s
existing secure backend. Switching a new profile’s protocol template supplies
that template’s suggested model ID and clears the previous credential reference;
changing the interface language keeps the draft.

Work uses native tool calls for file changes and governed tests. For a compatible
local or API model, edit its connection, open **Connection settings**, and select
**This model supports tool calling** if the model and endpoint support it.
Saving records the capability declaration. Review the first actual tool request
and its result in Work before relying on that model for edits or tests.

**中文提示：** 从“设置 → 模型与凭据 → 模型 → 添加模型”开始，选择服务商。
内置服务端点支持快捷配置。填写模型 ID 和密钥，点“连接模型”。保存后回到对话即可选择已注册的模型。
本地 Ollama 无需密钥。添加第二个模型会分配独立连接 ID，不覆盖原来的连接。“已注册模型”和“已保存连接”是两份独立名单。模型 ID 应使用
服务商实际接受的标识，例如 DeepSeek 官方 API 的 `deepseek-flash`。
保存配置不发起推理；“运行推理测试”是一次明确的模型调用，可能产生费用。
“连接配置”“用量”“运行记录”分开展示，切换分类保留未保存草稿。
如果本地或 API 模型支持原生工具调用，可在“编辑连接 → 连接设置”中启用“此模型支持工具调用”。
启用后先在任务记录里检查一次实际调用，再用这个模型修改文件或运行测试。
Never put a key in layout JSON, ordinary configuration, source or a screenshot.

```bash
apeir provider add
apeir --no-intelligence provider list
apeir --no-intelligence provider show PROVIDER_ID
apeir --no-intelligence provider status
apeir --no-intelligence provider doctor
```

Replace `PROVIDER_ID` with the saved identity. `provider quick` is an existing
shortcut with process-scoped credentials; those values do not survive restart.

Editing a profile blocks removal and inference tests until the edit is saved or
cancelled. A test always uses saved configuration. Refreshing Provider metadata
retires the old test badge; original request and usage records remain in Runtime.
Reported Provider status is not proof of endpoint authentication or inference.
The result names its actual tested model. Missing usage and cost stay UNKNOWN.

## Workspace and connection

The native wizard selects the local workspace and can skip model setup. A remote
Controller retains its own workspace; local initialization does not manage that
remote host. Pending connection/restart results belong to their original session,
including A→B→A switches. Changing Controller retires the previous identity and
requests; do not reuse its credential or approvals.

![Model connections managed directly in Settings](../../media/studio-model-settings-compact-source.png)

*Saved connections in the source build, with model execution disabled. Saving
a profile does not send a model request; this is not native key-store validation.*

## Cloud and local services

| Protocol/service | Current boundary |
| --- | --- |
| OpenAI-compatible cloud API | Requires its actual supported endpoint, model ID, authentication and parameters |
| Compatible DeepSeek endpoint | Use the implemented compatible protocol; the vendor name alone proves nothing |
| Ollama / llama.cpp / vLLM service | Start the actual local service separately; verify its protocol, model and hardware |
| Anthropic Messages | Production calls are BLOCKED: the frozen NKI Worker has no Messages backend; the wizard disables that protocol |
| Claude behind a compatible proxy | Only a genuinely implemented OpenAI-compatible proxy can use that adapter |
| Native Gemini protocol | Not implemented in this configuration; keep unavailable or use a genuinely supported compatible endpoint |

For the official DeepSeek API, Studio and the CLI suggest `deepseek-flash` for
new connections. If a saved profile uses the retired `deepseek-chat` or
`deepseek-reasoner` name, review the current price and edit the model ID
explicitly. Existing profiles and registered Workflow definitions retain their
saved IDs. [DeepSeek models and pricing](https://api-docs.deepseek.com/quick_start/pricing/)

These are adapter paths, not an all-model compatibility list. Installing a model
file does not start a server. Tool calling, vision, reasoning options, context
limits and streaming need actual endpoint support. The selected protocol takes
precedence over the display name or port.

Provider URLs reject embedded credentials, queries and fragments. The existing
Anthropic configuration adapter can normalize root, `/v1` and messages URLs;
that normalization does not supply a production Messages backend. Review and
resave older profiles explicitly rather than silently rewriting them.

### Model identities and local routing

Gateway IDs are scoped to the Provider: for example, `cloud/vendor/model` and
`workstation/vendor/model`. The backend receives its original vendor ID. After
upgrading an old slash-containing unscoped ID, reselect it from the current
catalog; ambiguous identities are not silently redirected.

Automatic local detection accepts exact loopback hosts. A profile called
“local”, a URL path or a similar-looking hostname does not establish locality.
A trusted remote inference node needs an explicit host locality declaration.
PRIVATE/OFFLINE routing does not silently switch to cloud services.

### Check pricing before sending a request

In **Models**, choose **Model to test** and expand **Pricing setup**. Enter the
rates from the provider for this exact model in USD per million tokens. Include
cache pricing when the provider meters cached tokens. Merge the generated entry
into the host catalog as described below. The form only prepares JSON. It never
changes the host budget or sends a test request.

若对话提示缺少模型费率，打开“模型”，选择“待测试模型”，展开“费率配置”。
按服务商公布的价格填写，单位是美元／百万 Token。把生成的条目合并到现有费率表，
将运行服务的电脑上的 `APEIR_MODEL_PRICING_FILE` 指向该文件的绝对路径，
再重启应用。重试前查看原执行记录。请勿把收费模型的价格填成零。

### Price an unmetered local model

If you control the local server and have verified that it serves this model
without a metered API, add an explicit entry to your reviewed pricing catalog.
Use the exact Provider ID and vendor model ID in Settings. For a Provider named
`workstation` serving `my-model`, a catalog containing only that entry looks like
this:

```json
{
  "models": {
    "workstation/my-model": {
      "input_per_million_usd": 0,
      "output_per_million_usd": 0,
      "cached_input_per_million_usd": 0,
      "cache_creation_input_per_million_usd": 0
    }
  }
}
```

Save the catalog as UTF-8 and set `APEIR_MODEL_PRICING_FILE` to the file's
absolute path on the Runtime host. Restart the Runtime or native Studio from
that environment. On PowerShell, set `$env:APEIR_MODEL_PRICING_FILE` before
launching Studio. Keep the reviewed rates for any cloud models in the same
catalog. A loopback URL can also be a proxy to a billed API, so price it using
the upstream rates in that case. [Cost configuration](../configuration/CONFIG_REFERENCE.md#cost-controls)

An explicit selected model remains locked, including collaboration roles.
Unavailable selection reports an error. Automatic routing uses the existing
Router; neither routing nor agent collaboration supplies execution permission.

## Test deliberately

```bash
apeir provider ping PROVIDER_ID --json
```

This checks reachability; it does not prove authenticated inference.

```bash
apeir provider test PROVIDER_ID --json
```

This sends a minimal request and can incur cost. It requires the configured
Gateway/NKI path, actual credentials, model and current budget authorization.
There is no direct SDK fallback. Inspect its original response and usage.

If Kernel rejects the saved credential reference, check the environment of
the Kernel host. When starting Kernel manually, pass the referenced variable
and authorize its exact name in `NOUS_ALLOWED_CREDENTIALS`. Studio supplies
the allowlist for credentials it manages on Windows.

If the Provider Worker cannot connect, check HTTPS reachability and certificate
trust from that host. The frozen Kernel starts the Worker with a restricted
environment that omits the parent process's proxy settings. A browser or CLI
that can reach a Provider through an environment proxy can still succeed at
the catalog check while the Worker's inference connection fails.

| State | Meaning |
| --- | --- |
| UNCONFIGURED | Required configuration or credential reference is missing |
| BLOCKED | A required execution boundary, protocol, permission or prerequisite is unavailable |
| Endpoint reachable | Network check passed; the model has not necessarily run |
| Model completed | Original inference completed; inspect the response and usage |
| UNKNOWN usage/cost | Not measured, not zero and not free |

A healthy Provider does not replace a registered model or prove tool support.
Actual cloud/local account qualification remains separate from deterministic
software tests. The current preview has no general all-model PASS.

## Change or recover a profile

Saved edits update the existing Registry and Gateway. Failed persistence retains
the previous record; a failed Gateway refresh fences execution until the saved
state is inspected. Other running processes are not silently synchronized.
Deleting a profile neither deletes its separate credential nor cancels a call
already admitted.

After a timeout, lost response or accounting error, inspect the original request
before another potentially billed call. Missing response does not establish
that the Provider did no work. Keep the original request/usage identity; do not
repeat inference to repair telemetry.

Loading, capacity queues and Kernel transport share the original request's
remaining time. A cancelled load or unload is failed, not ready; inspect its
resource state before an explicit recovery. Cancelling one waiting caller does
not cancel another caller's shared load. Unloading a model does not prove that an
already-dispatched remote request stopped or incurred no cost.

## See also

[Context, Tokens and cost](CONTEXT_AND_USAGE.md) ·
[Recorded activity](USER_GUIDE.md#watching-a-request) ·
[Provider SDK development](../../development/PROVIDER_DEVELOPMENT.md)

`nous provider` remains a compatibility alias for `apeir provider`.
