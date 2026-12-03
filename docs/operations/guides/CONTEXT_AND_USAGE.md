# Inspect context, Tokens and cost

Check what the application selected, what the Provider reported and which
statistics remain unknown. These are different records; an input manifest is
not a delivery receipt, and cached Tokens are not a money-saving measurement.

## Inspecting actual model input

Choose **Inspect model input** on a response or **Inspect active input** during a
request. **Recorded model input** opens a prior Run after restart without another
model call. Conversation, Run and Trace IDs keep their separate meanings.

The persisted content-free manifest records roles, counts, digests, tool
declarations, selected/omitted context and preceding tool-result metadata. A
successful file read identifies its relative source, selected lines and digest
from the same bytes. File text and tool arguments are not duplicated into these
metadata events. Failed reads are not reported as successful access.

A saved Workspace reference selects a path/SHA-256. **Send** requests a current
bounded read and separate Provider-transfer admission; selection alone sends no
bytes. Safe reading, current versions and permissions are rechecked at actual
Gateway attempts. Revocation blocks later transfer, though already sent bytes
cannot be recalled. Default configuration grants no sharing permission. Use the
host-owned [context permission policy](../configuration/CONFIG_REFERENCE.md#context-permission-policy);
Windows requires its same-handle owner/protected-DACL contract. Unsupported safe
readers remain BLOCKED.

The manifest describes **application Gateway input**, not the Provider's final
HTTP envelope or proof of receipt. It is bounded to 256 messages, 64 tools and 128
sources; complete counts/digest remain available. The inspector reads at most
1,600 events with explicit truncation. Missing/legacy events stay UNKNOWN.
Work model decisions now record their prepared input in the same EventStream.
The inspector pairs start/end records by unique invocation ID, including after a
host restart. A prepared Work manifest is not proof of execution admission or
Provider receipt. Collaborative worker/reviewer inputs remain outside this scope.

The archived conversation excerpt is untrusted, incomplete history, not a
semantic summary or permission. Conversation selection reads the archive and
recent messages from one WAL snapshot. Recent input takes priority over the
optional archive; the selection records omitted messages and excerpt size. An
oversized latest message remains whole and is explicitly marked over budget;
the subsequent model/Context limits still apply. Stored history is unchanged.

历史摘录不是完整记忆，也不授予权限。当前输入优先于可选摘录；超长的当前意图会被明确
标记，不会被静默截断。输入清单不保存提示词或文件正文，缓存 Token 也不等于节省费用。

 Context snapshots preserve source/version,
owner, digests and omission reasons. Required objectives, plans and governance
items stay whole; an insufficient budget blocks dispatch. Work Harness separately
bounds prepared JSON to 96,000 characters and pauses before dispatch rather than
cutting a goal in half. Character and Token estimates are not measured usage.
Incremental snapshot APIs exist, but do not establish a qualified incremental
project-cache path throughout Chat.

Raw attachment/drop/paste delivery and Chat Node/privacy/per-request-budget
controls are unavailable in this path and are refused without clearing the
draft. Use admitted saved-file references. Configure the existing Provider and
budget policy before sending; disabled controls must not silently ignore input.

## Remember me

In Chat, type `Remember: Prefer small test fixtures.` or `记住：默认用中文回复。`
Review the preview and choose **Save memory**. This step runs locally and does
not use a model. You can also add, search, edit or delete an entry under
**Settings → Remember me**. Use **Personal** for a preference and **Current
project** for a project note. Both live in the authenticated local Runtime's
database. Separate Runtime roots have separate memory.

Turn on **Use saved memory in model requests** to include relevant entries in
new requests. The model handling the request can receive those entries. Only a
few entries can be selected. Choose **Skip saved memory** before sending the
first message to keep saved entries out of that conversation. Normal history
still works. **Inspect model input** shows the entries selected by ID and why
they were included. Pausing or deleting an entry stops future recall. Past
conversations, backups and content already sent to a provider can still contain
the information.

对话里输入「记住：默认用中文回复。」即可预览，点保存才会写入。个人偏好和项目备注
可在**设置 → 记住我**里查找、编辑或删除。记忆默认不随模型请求发送，启用后，
实际处理请求的模型可能收到相关条目。新对话可勾选**不使用长期记忆**，对话历史
仍会保存。暂停或删除只影响以后的记忆检索。

## Model usage and cost

**Model Lab / Usage** and the status bar read the same CostController journal via
`GET /api/v1/usage`. Change the UTC day and inspect original request/attempt/
receipt references. Controller changes clear old pending reads and billing data.
Reported, derived, estimated and unknown values, cache counters, pending requests
and reservations remain distinct. Missing usage/cost is UNKNOWN, not zero.
Reported usage is telemetry, not an independently verified invoice.

Budgets reserve before dispatch. A timeout/cancellation does not prove a request
was free, and cancellation cannot undo an already admitted charge. Parallel
children retain their own parent bindings, deadlines and unsettled accounting;
a missing response does not permit a new fan-out. A child cancellation is not
automatically parent cancellation. Positive aggregate limits cannot undo charges
from concurrent requests already dispatched.

**What reduces avoidable work today:** bounded context selection, deterministic
tool reads, one path for ordinary code/test requests and bounded archived-excerpt
loading. **What has not been demonstrated:** a general Token-saving percentage,
a real-model twenty-task cost comparison or complete semantic long-task
compression. Exact model choice stays locked; cheaper is not a substitute for
correct. See [measured scope](../../acceptance/ENGINEERING_REVIEW.md#developer-intent-and-model-selection-correction--2026-10-27).

Pricing uses the existing host-selected `APEIR_MODEL_PRICING_FILE`. Unknown
prices stay unknown. Token-only policy requires both existing
`APEIR_MAX_DAILY_COST_USD` and `APEIR_MAX_RETRY_COST_USD` to be `none`; this read
view never changes policy or invents a vendor billing cap.


Event views pause their read polling while the browser page is hidden and resume
from the original cursor when visible. This does not cancel backend execution.
Conversation database paths use the existing static link/sidecar admission check;
this is not at-rest encryption or protection against a compromised OS owner.
