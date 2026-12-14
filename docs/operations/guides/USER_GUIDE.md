# Use APEIR Studio

<!-- Compatibility anchors for existing documentation links. -->
<a name="apeir-runtime--user-guide"></a>


Open a project, arrange the workspace and inspect an original task. Start the
Runtime and Studio through [Quick Start](../getting-started/QUICK_START.md).
A model account is optional for file browsing and supported pure workflows.

## Your first task

1. Connect to the Runtime that owns your selected workspace. Check its actual
   Runtime/Kernel status; an unconfigured model is not a failed installation.
2. Open **Files**, select a project file and read it in the editor.
3. Review a draft through [workspace changes](#reviewing-workspace-changes), or
   import [Hello Workflow](../../../examples/hello_workflow/README.md).
4. Open **Tasks**, **Evidence** or the original Run to inspect its records.
   Keep that identity when reconnecting or recovering a lost response.

For a model request, first [configure a Provider](PROVIDER_GUIDE.md).
Model output and tool availability do not grant permission to modify files.

## APEIR Studio

Install and connect using the [Quick Start](../getting-started/QUICK_START.md).
For source development, use the same revision, Node.js 22.19+ and the existing scripts:

```bash
cd desktop
npm ci
npm run dev
```

New workspaces open with the Software Development layout: files and editor on
the left, Chat on the right, with Tasks/Evidence opened below when needed. Saved layouts
keep their original positions and panels. Apply a different preset through
**Layout → Template**, or reopen your saved arrangement from the layout library.
The left rail selects Overview, Develop, Workflow, Run, Resources, or Tools.
**Panels** switches to an open panel or opens it if needed. Use **+** to add a
separate instance. Both menus float above the workspace. Press **Esc** to dismiss.
**Ctrl/Cmd+K** searches panels and recorded activity.
Project details, editor display settings and recorded model inputs are available
from the editor toolbar. They no longer take several rows above the file.

新工作区采用软件开发布局：文件与编辑器在左，对话在右，任务和证据在需要时从下方打开。
已有布局不会被改写。在“布局 → 模板”中可切换预设；项目详情、视图设置和模型输入
记录收在编辑器工具栏中。左侧“面板”优先切回已有窗口。需要同时打开两份时，
用顶部的“+”。按 Esc 收起菜单。

Choose a project file or click **New file**. Enter a project-relative path and
press **Ctrl/Cmd+S** or **Save…** to review the diff. Confirm the save, then
approve the original request if prompted. The file stays unchanged until the
write succeeds. Changing the path creates a copy at a new location. To update
an existing file, open it first so Studio can check its version.

If Studio has no trusted human session, the workspace owner can review the
**Request ID** using the [local CLI](../../development/CLI_REFERENCE.md#execution)
in the same workspace. Choose **Check approval** after the decision. This only
refreshes the pending list. Verify the decision before reviewing and confirming
the original edit again.

打开项目文件或点“新建文件”，填写相对项目目录的路径。按 **Ctrl/Cmd+S** 或点
**保存…** 核对差异，再点 **确认保存**。如需审批，核对原请求后再批准。
改路径会另存一份。要修改已有文件，请先打开它。根目录的 `workspace.json`
是只读配置，默认收在“工作区配置”里。若在工作区所在电脑上通过命令行处理了
审批，点“刷新审批状态”。刷新不会写入文件，也不代表审批通过。

In Studio, **Discuss saved file** sends the saved path/version reference to the
existing Chat panel. It does not read or send the file yet. Send or clear a Chat
draft before replacing its selected context. The editor retains its own scroll
position; new messages follow only while the reader is near the message bottom.

Studio 中的“讨论已保存文件”会打开现有对话并附上文件引用，不会立即读取或发送正文。
更换引用前请先发送或清空对话草稿；编辑器与对话各自滚动。

Empty Chat offers **Connect a model**, **Open project files** and **Open Workflow**;
these open existing views without submitting a task.
**Layout → Operations Console → Controller connection** configures the Runtime
address and protected service session token. That token is not a Provider API key.

![Studio Software Development layout](../../media/studio-workspace-source.png)

Source browser preview with an actual model-disabled Runtime. This screenshot
is not Windows installation or live model qualification.

| Action | How |
| --- | --- |
| Split or group panels | Drag a tab to an edge or another tab strip |
| Resize | Drag a splitter; host minimum sizes keep each pane usable |
| Snap, maximize, restore or close | Use the panel title-bar arrangement menu |
| Maximize a group | Double-click its tab strip; **Show all panels** restores it |
| Find a panel | Ctrl/Cmd+Shift+P |
| Search panels and Runtime history | Ctrl/Cmd+K; arrows to select, Enter to open |
| Arrange Dashboard widgets | **Customize Overview**, or Ctrl/Cmd+Alt+L |
| Open settings | Settings at the bottom of the rail, or Ctrl/Cmd+, |
| Save the layout | Automatic after a short delay, or Ctrl/Cmd+Alt+S |
| Dismiss the current menu or search | Escape; the view underneath stays open |

Saved visible panels load when the workspace opens. A hidden panel loads on its
first visit, then keeps its instance and draft while you switch views or split
the workspace. This restores presentation; it does not start a new Work.

Enable or disable installed UI extensions in **Tools → UI Extensions**. Their
existing Registry keeps that choice across restart. Disabled or removed
contributions retain their layout slot and show their actual unavailable state.
Skills keep their separate installation/load/enable controls in Operations Console;
loading instructions does not execute a Tool. Local model service installation and
startup are separate from opening a Models panel.

Set up models in **Settings → Models & credentials**. **Models** lists registered
models and saved connections; **API keys** manages the local native credential
store. Select a Provider and save its key, then select that saved reference when
adding a connection. Saving shows progress and restarts the local Runtime;
inference remains a separate, explicit action. See the
[model setup guide](PROVIDER_GUIDE.md#configure).

While adding or editing a connection, Studio shows its form and retains the
model list in the background. Save or cancel to return to the list and explicit
inference test. Editing a connection never starts a model request.

Settings opens inside the workspace. Switch back to a panel without discarding
the form, then return to Settings to continue. Unsaved settings are marked with
a dot in the rail. Save or cancel them before replacing the layout or leaving
Studio. Settings remembers the category you were using; it does not open another
page when a key is saved.

Search opens existing panels, project files and recorded conversations. Recorded
Runs and artifacts open in the Inspector beside your work; the editor remains
usable. Search never starts a Run. A conversation draft must be sent or cleared
before switching to another conversation. Add panel, the layout library and
window-arrangement menus close when you open another utility.

Panel movement does not execute Work. Closing a panel does not cancel its
background task. Floating OS windows remain disabled. **Settings → General**
contains language and the existing Light/Dark/System themes. Preferences apply
without replacing mounted editors. A previous version-1 layout supplies its
language when no application preference exists; importing another layout does
not override an explicitly selected application language.

When the available dock area cannot fit every pane’s minimum size, Studio
focuses one group temporarily. Use section views or the panel library to reach
other panels. Widening the window restores the split arrangement. Automatic
compact focus is excluded from saved/exported layouts; original IDs, proportions,
Dashboard coordinates and drafts remain intact. Manually maximized groups remain
an explicit user choice.

**中文提示：** 语言和主题集中在“设置 → 通用”，快捷键为 Ctrl/Cmd+,。
左侧选择功能分类，上方切换具体视图；“添加面板”用于另开实例。
设置在工作区内打开，切回面板不会丢掉表单。Ctrl/Cmd+K 可搜索面板与历史；
任务详情显示在侧栏，不挡住编辑区。Esc 只关闭当前菜单或搜索，不连带关闭下一层。
窄屏会临时聚焦当前面板组，放大后还原分屏。布局保存不等于保存文件或提交任务。

![Shared settings in the actual Chinese dark-theme Studio](../../media/studio-settings-source.png)

*Settings in the source build.*

**Workspace → Layout library** saves named Global, Workspace, Template and
Dashboard arrangements. Load, duplicate, rename, export or remove an entry there.
Workspace entries use the actual Controller and directory; Dashboard entries
contain Dashboard panels only. Stale concurrent saves are rejected: reload the
library before editing again. Writes need browser Web Locks. Limits are16 entries
and 1 MiB. A rejected import or full library preserves earlier entries.

Version1 layouts and old Dashboard geometry remain compatible. Layout exports
contain presentation settings, not file contents, credentials, approvals or Work.
Resolve unsaved drafts and pending actions before replacing a layout. Rejected
saved bytes are retained until an explicit replacement. Editor drafts remain in
memory; saving a layout is not saving source files.

Add **Dashboard**, then enter **Customize Overview** to add, move, resize, duplicate,
pause or configure widgets. **···** contains save/import/export/reset. Small
windows stack cards without rewriting saved coordinates. Widgets share existing
read subscriptions rather than creating a timer each. Node memory requires a
current trusted report; logical CPU capacity is not CPU utilization. Topology
uses exact reported Device-to-Node bindings. Missing data stays UNKNOWN, and
unsupported GPU/network/sensor metrics stay UNSUPPORTED.

### Overview / 概览

A new Dashboard starts with project shortcuts, recent Workflow runs and project notes. Open
**Model settings** to add a connection, or choose **View result** on a Workflow
row to inspect that original run. Runtime, Kernel, usage and topology cards are
available under **Add widget**. The status bar opens connection diagnostics.

**Simple, Standard and Professional** change information density, not the saved
panel arrangement. Widget settings add compact/comfortable density, theme-token
accents, a small icon set, card/plain presentation and collection sorting.
In layout editing, focus a widget title and use arrow keys to move it;
Shift+arrows changes its size. Invalid bounds or collisions leave it unchanged.
Version1 configurations stay version1 until a new presentation setting is chosen;
version2 retains the original widget IDs and grid coordinates. Both formats use
the same Layout library, import validation and size limits.

| Widget | Source and scope |
| --- | --- |
| Model Usage / Cache tokens | Existing CostController, selected UTC day (today by default). Nullable counters remain UNKNOWN; estimates remain estimates. Cached-input share is not money saved. |
| Workflow Progress | Existing WorkflowStore, newest100 runs. Recorded completed/skipped steps are not an ETA, a test result or independent effect verification. Expand Run ID for the original identity. |
| Quick Actions | Opens the existing Chat, Files, Models, Tasks or Workflow panel. Adding a separate instance remains available through Add panel. It never submits a task. |
| Project notes | A short preview of `PROJECT_CONTEXT.md` in the active workspace. Existing dashboards can add the card through **Add widget**. |
| Node resources / topology | Current trusted resource reports and exact Device-to-Node bindings. No inferred GPU load or network throughput. |

In **Widget settings**, Usage and Cache cards accept a UTC date; **Today** restores
the live daily view. Usage cards also let you choose the displayed fields. This
is a daily ledger view, not a sum across a date range. Up to eight visible dates
share one request each per refresh; additional dates show the limit until another
is paused. Changing Controller retires the original reads and cached projections.
Historical receipts stay historical; the budget policy shown in details is the
currently configured policy, not a reconstructed historical policy.

日期和字段只控制展示，不授予数据访问或模型执行权限。布局保存这些选择，
不保存账务内容；未知用量和未知费用仍显示 UNKNOWN。

快捷入口优先切回已打开的面板，保留未提交的对话草稿。关闭面板、停止等待
和取消后端执行仍是不同操作。布局文件不保存提示词、API密钥或审批权限。

Use **Create project notes** to draft the file in the workspace editor. Preview and save
the change through the usual approval flow. The card refreshes from the workspace
while visible. To use the notes in a conversation, choose **Attach to chat** and
send your message. Chat submits the saved file reference, and Runtime checks the
revision again before handing context to the model.

在**项目要点**中可以置顶计划、负责人和验收标准。保存后的内容随工程文件保留，
打开概览时会刷新。点击**附到对话**只准备附件，发送消息后才会使用该版本。

GitHub authorization/activity and Ollama download/load/unload management are not
implemented in Overview. Configure supported local endpoints in Models; service
health is not inference qualification. The default path never installs a model,
opens a port or silently switches to a cloud Provider.

## Watching a request

| Data / 数据 | Current behavior |
| --- | --- |
| Chat model/tool progress | Reads recorded Run events every 500 ms while active, plus request latency |
| Original Work activity | Follows the saved event cursor while the Inspector is visible |
| Dashboard health and resource records | Shared five-second refresh while the corresponding data is in use |
| Model response text | Complete NKI response; no token-by-token production stream |
| Device effect | Requires the original receipt, independent observation and verification; a status card is not proof |

“正在处理”表示请求状态，不是对模型内部推理过程的转录。
事件断线不代表执行已停止；模型回复成功也不代表设备效果已验证。

Choose a model next to the message box or leave it on **Auto** for the Runtime
to route. **Live activity** shows where the Runtime dispatched the model
request. The reply and conversation history keep the model reported in its
result. If no model can run, Chat reports the reason.

New composers start in **Chat only**; opening a saved file for discussion
starts in **Read only** if no mode has been selected. Select **Agent** when
you want the model to use the available workspace tools and prepare changes.
**Run as Work** starts a separately governed task from the same draft.
For related changes, select **Review files together** first. This asks the model
to propose complete files in a batch. It must read existing files first.
Check that every intended file appears in the diff before approving.
The option leaves ordinary Chat and read-only requests unchanged.

新对话默认使用 **仅对话**。从工作区打开已保存文件进行讨论时，未手动选择
模式的编辑框使用 **只读**。需要模型使用工作区工具或准备修改时，显式选择
**Agent**。也可以从同一草稿直接选择 **作为任务执行**。

Activity also records tool calls,
workspace files actually read, and requests waiting for approval. A read shows
the saved file path and available line range. **Inspect model input** shows what
was prepared for a model call. APEIR reads Run events every 500 ms plus request
latency. Incremental answer text is unavailable on the current Kernel path.

Use **Run as Work** in Chat when a task needs the Work tool catalog and
durable recovery. Select the model and mode, then review the original approval
if Runtime asks for it. Open **Original Work** from Chat or **View Work Activity**
from Tasks to follow the same run. Expand **Original record** for its saved
result and verification. If a tool asks for approval, the activity links to the
recorded request. The editable draft stays in place until Work admission succeeds.

For a file change, check each diff in **View Work Activity**. **Approve file
changes** records your decision. In **Tasks**, choose **Resume original task**.
If asked to approve the resume itself, review that request and select resume
again. Project tests have their own approval. Open **Test evidence** to see the
recorded Run, input snapshot and artifact digest. A passing result covers that
snapshot only.

在 **任务 → 查看任务动态** 里逐个核对文件差异。**批准文件修改** 只记录审批决定。
回到任务面板，选择 **恢复原任务**。如果恢复操作也需要审批，核对并批准后再点一次恢复。
项目测试单独申请授权。在 **测试证据** 中可以查看原始运行编号、输入快照和制品摘要。
测试通过只代表当时的快照。

**Stop waiting** closes the browser request. To check what actually happened,
use **Check original response**. Studio can reconnect to that request after a
reload in the same tab. When Runtime has no confirmed result, Studio keeps the
original ID and shows that the result is pending. Model-authored changes open
their original review through **Review changes**. Approval remains a human
action on the displayed change.

对话中的 **作为任务执行** 使用现有任务和工具权限。遇到断线时，可从
**查询原始回复** 查看同一条记录。**停止等待** 只结束本次前端等待。
模型提交文件修改后，可从 **审查修改** 打开原提案。

Project browsing and search skip Runtime-owned state under `.apeir`, `.nous`
and the legacy root-level evaluation and experience databases. Their supported
views are Usage, Tasks and Evidence.

对话中的 **实时动态** 会显示模型调用、工具、已读取的文件和行号，以及等待审批的任务。
打开 **检查模型输入** 可以查看该轮输入的来源记录。

Expand **Activity details** for recorded Provider/model identities, tool names,
Capability, scope and original invocation/approval/receipt references. Only
allowlisted metadata is displayed; raw tool arguments and private payloads stay
out of the card. **Execution activity** on a saved reply reads its original Run
without replaying execution. Live activity is bounded to 80 recent events;
historical inspection initially reads up to 200. A disconnected event reader
shows a reconnecting state: that does not establish that the backend task stopped.
Missing usage remains UNKNOWN; receipt-backed Usage remains the accounting view.

If a model returns an invalid decision, **Tasks → Needs Input** keeps the original
task and shows what needs attention. Check the model settings or task instructions,
then choose **Resume original task**. A rejected response is not retried automatically.
If the action needs approval, **Review approval** opens the existing Inspector.
Approve or deny the bound request there, then repeat the task action yourself.
Approval does not silently resume execution.

模型回复格式或计划不合法时，原任务会保留在“需要处理”中。
检查设置后恢复原任务即可，不必重新提交。需要审批的操作仍须单独批准；
读取历史、重启程序或关闭面板都不会自动重试模型调用。

**Stop waiting** closes the local request and event reader. It does not confirm
Runtime cancellation or stop an already admitted charge. The message retains
**Execution activity** for the original Run; inspect that record before submitting
the task again. A lost response also retains its original activity link. While a
request is active, Enter preserves the next draft instead of dispatching an
overlapping request.
“停止等待”不等于后端已取消；请先核对原始记录，避免重复提交。

When an Agent request explicitly allows networking, `search_web` calls the same
governed `network.fetch`/Research service used by the **Research** tab. It accepts
a query and a bounded result count; it cannot change authorization or choose an
arbitrary transport. Research retains results, citations and snapshots under the
existing approval rules. Read-only Chat does not offer network tools. The existing
specified-URL fetch remains separate. Search HTML parsing and site availability
still depend on the actual source; a search result is not a verified claim.

The frozen NKI operation returns a complete response, so production Chat does
not offer token-by-token model output. Event progress remains available during
the wait. A complete extension-use ledger also remains pending: an installed or
loaded Skill does not establish that a model used it in a particular request.

![Dark Dashboard with actual Runtime data; absent resources remain UNKNOWN](../../media/studio-source-overview.png)

*Overview in the source build. Unavailable measurements remain unknown.*

## Reviewing workspace changes

Open a real project in **Files / Operations → Workspace**. The Project header
shows its directory name; expand **Project details** for the full path and
capability availability. **Inspect model input** opens recorded input details. Read the relevant
files, edit drafts and choose **Review draft files**. The existing Proposal
Workflow records paths, original/replacement SHA-256, exact Diff and CAS refs.
Expand **File versions** to inspect original, replacement and current hashes.
Review the Diff, obtain independent **Approve Once**, then resume the original
request. **Deny** changes no files. File versions and current permissions are
checked again before writing; changed files are not silently overwritten.

**Ask** is read-only. **Edit** exposes proposal tools only to an admitted model
and does not send unsaved editor contents automatically. The original Work,
Proposal and approval IDs remain bound. Missing Kernel/model stays explicit.
After a lost response, inspect the original proposal, actual files and evidence;
recovery observes the original attempt instead of writing again. Cancellation
fences later admission but cannot undo an effect already produced.

![A two-file change proposal after approval](../../media/studio-workspace-review-source.png)

File MATCH means observed bytes match the reviewed proposal in runtime-service
scope. It does not mean tests ran or a physical effect was verified. Multi-file
recovery is not universal atomic rollback. Original bytes, replacement bytes and
per-file intentions remain available; a partially applied or uncertain write
cannot re-enter the model's write tool.

## Professional Workbench

Up to 12 editor tabs keep independent drafts, loaded digests, Diff and write
records in memory. Arrow keys, Home and End navigate tabs. Close/reopen to read
an externally changed file. Dirty tabs require explicit discard; pending approval
retains its original operation. Save/export protected state before changing
Controller or reloading. Layout preferences do not contain editor contents.

Workspace APIs share the existing `/api/v1/developer/workspace/` family:
`files`, `file`, `search`, `preview`, `write` and `run`; capability inspection is
`GET /api/v1/developer/capabilities`. Existing-file writes require the loaded
SHA-256 and reject stale edits with `NOUS_WORKSPACE_CONFLICT`. Successful single
replacements are atomic and retain recovery copies under
`.nous/backups/workbench/<run_id>/`.

Execution uses installed fixed profiles: `python`, `python-compile`, `pytest`,
`python-unittest`, `vitest`, `node` and `cargo-test`, with bounded workspace-relative targets, network denial,
time/output limits and ProcessSandbox admission. Inspect command, directory,
stdout/stderr, exit status and original Run/EventStream. Missing strict isolation
is BLOCKED; there is no unrestricted host-Shell fallback. Controlled Commands
and ProcessSession logs/stdin are not a complete interactive PTY or Git Studio.
Model-facing command/move/remove shortcuts without durable admission stay unavailable.

For a standard-library Python project, select **python-unittest** and its test
directory. On Linux, **pytest** and **vitest** require the respective tools in the
[operator-reviewed test VM](../deployment/DEPLOYMENT.md#add-pytest-or-vitest).
The result distinguishes command completion from reported
`PASS`, `FAIL` or `UNKNOWN` tests and links the original Run and Artifact. Empty or
all-skipped suites do not pass. Model tools use the same profile after approval.
Evaluation only inspects the recorded Run; opening a report does not run tests.

In a coding task, an approved Proposal supplies the reviewed Diff. A fresh file
readback must still match it. The task then requests **Run project tests** through
the same approval path and keeps the original test result; a second terminal or
Git command is not needed to verify that Proposal. A missing VM, failed suite or
uncertain response remains visible and cannot be cleared by a model's summary.

A completed read-only test failure can be inspected by resuming
its original Work. This retains the failed result and lets the host return to
source analysis; it does not repeat the test. A new edit or test still requires
its own admission. Missing receipts, timeouts and uncertain effects remain blocked.

![Installed Source Preview showing the original completed Work beside its unchanged project test file](../../media/studio-original-work-source.png)

*Saved task results in the source build.*

In **Environment**, select **Read-only workspace / 只读工程** for the qualified
Linux profile. It runs only the pinned interpreter against staged inputs;
it does not enable general Linux commands or grant project writes. A local
environment uses the Runtime host's OS, while OCI contracts keep their own
explicit platform. The original run Artifact records the selected read-only scope.

## Interactive project execution

The project cursor links conversation, project, original Work, Run and checkpoint.
A governed step-budget pause creates a recoverable checkpoint rather than a
success message. Durable AgentSession/Workflow stores exist; this does not prove
an interrupted in-memory Chat turn can automatically resume after restart.
Proposal and pure Workflow restart recovery have separate exercised paths.


<!-- Existing guide anchors remain available for incoming links. -->
<a name="what-is-apeir"></a>
<a name="installation"></a>
<a name="your-first-interaction"></a>
<a name="concepts"></a>
<a name="common-tasks"></a>

## Next steps

[Install APEIR](../getting-started/QUICK_START.md) ·
[Connect a model](PROVIDER_GUIDE.md) · [Build a workflow](WORKFLOW_GUIDE.md) ·
[Inspect context and usage](CONTEXT_AND_USAGE.md) · [CLI reference](../../development/CLI_REFERENCE.md)
