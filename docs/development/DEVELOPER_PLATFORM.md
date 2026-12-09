# Developer guide / 开发者指南

Start with a working checkout from [Quick Start](../operations/getting-started/QUICK_START.md#developer-setup).
This page helps you find the interface you need and the code that implements it.

APEIR is the platform. **Studio** is the workspace, **Runtime** handles execution
and permissions, and **Kernel** is the separately maintained execution component.

## Studio

<a name="surfaces"></a>
<a name="apeir-studio"></a>
<a name="overview--概览"></a>
<a name="watching-a-request"></a>
<a name="reviewing-workspace-changes"></a>
<a name="professional-workbench"></a>
<a name="interactive-project-execution"></a>

Use the existing panel registry, layout library and design tokens when extending
the interface. Layout configuration describes presentation; task state stays in
the Runtime.

First launch asks for a workspace, then opens Studio. Model connections can be
added in **Settings → Models & credentials**; **More options → Full setup** keeps
the detailed configuration flow available. Connection checks and recovery details
are expandable. The opening transition respects reduced-motion preferences and
does not delay loading or submit work.

首次使用只需选择工作空间。模型可稍后在设置中添加；连接详情和完整设置按需展开。
跳过设置不会把未连接的 Runtime 标记为在线。

- [Studio guide](../operations/guides/USER_GUIDE.md): navigation, panels and saved layouts.
- [Project changes](../operations/guides/USER_GUIDE.md#reviewing-workspace-changes): editor, diffs and approval.
- [Task activity](../operations/guides/USER_GUIDE.md#watching-a-request): requests, tools and results.
- [Project tests](../operations/guides/USER_GUIDE.md#professional-workbench): the governed test profile and its environment requirements.

The Work host uses the existing `run_project_tests` capability after file approval.
Its read-only unittest profile supports local project imports and package-relative
tests. Approval, original test records and Artifact integrity are separate checks;
there is no unrestricted terminal fallback.

A completed assertion failure from the strict test VM can send Work back to
source inspection without an extra resume action. Work checks the original test
Run, its Artifact digest and the bound action before continuing. A repeat of the
same failed test waits for a reviewed change. Timeout, incomplete results and
unqualified backends continue to require reconciliation.

Large Work inputs keep the full objective, constraints and approval boundaries.
The model receives excerpts of selected large tool outputs, with their original
action references retained. Studio's model-input inspector reports the removed
characters alongside the separate estimated and Provider-reported Token counts.

Model decisions are validated before tool dispatch, including loaded tool schemas
and replacement-plan dependencies. Invalid or truncated responses pause the
original Work for explicit recovery; they do not grant an action or trigger an
automatic inference retry. Task controls keep the service request separate from
human approval, using the existing Inspector and Governance broker.

## Models and Providers

<a name="first-use-configuration-and-model-tests"></a>
<a name="inspecting-actual-model-input"></a>
<a name="model-usage-and-cost"></a>
<a name="model-evidence"></a>

Use [Models and Providers](../operations/guides/PROVIDER_GUIDE.md) to connect an
existing service. Local and cloud profiles can coexist. To implement an adapter,
use the [Provider SDK](PROVIDER_DEVELOPMENT.md) and [Hello Provider](../../examples/hello_provider/README.md).
Model requests use the existing Gateway; an adapter supplies an implementation,
not approval for its own operations.

[Context and Usage](../operations/guides/CONTEXT_AND_USAGE.md) explains selected
files, model input, Tokens and cost. [Remember me](../operations/guides/CONTEXT_AND_USAGE.md#remember-me)
covers reviewed, opt-in recall through the local Runtime. Unreported usage remains unknown.

## Workflow

<a name="visual-workflow-builder"></a>

The visual editor and CLI use the same `WorkflowDefinition` and Runtime.
Start with [Hello Workflow](../../examples/hello_workflow/README.md), then use the
[Workflow guide](../operations/guides/WORKFLOW_GUIDE.md) for supported handlers,
data bindings, approval and recovery. Keep canvas coordinates out of execution
parameters.

## Extensions

<a name="declarative-ui-extension-sdk"></a>

[UI Extension SDK](STUDIO_UI_EXTENSIONS.md) documents declarative panels and
widgets. Copy [System Monitor](../../examples/studio_system_monitor/README.md)
into a separate project to develop against the public contract. The host renders
these contributions; arbitrary third-party JavaScript is not enabled.

### Skills and tools

Open **Studio → Extensions**. **Installed** lists Skills, interface widgets and
tool packages; **Discover** offers registered Skill catalogs and package import.
Search or filter by type, review the package, then install it. Skills support
updates, instruction loading, enable/disable and uninstall. Source and permission
details stay available without filling the main list. Follow
[Hello Skill](../../examples/hello_skill/README.md) for a local catalog example.

An instruction Skill supplies text. Executable tools need a supported handler
and execution permission. Installing a package does not grant either.
[Extension formats](ECOSYSTEM.md) covers the available integration paths.

MCP/OpenAPI packages can be imported as JSON, then separately opted into Work.
The existing Extension CLI owns Kernel admission, capability approval and MCP
tool discovery. Work loads enabled, authorized tool schemas on demand and
rechecks the exact installed version before each call. A missing Kernel or
executor remains blocked. See [tool setup](STUDIO_UI_EXTENSIONS.md#tool-packages).
There is no qualified public publisher marketplace yet.

## SDK

<a name="m36-public-runtime-sdk-audit"></a>
<a name="source-sdk-onboarding"></a>
<a name="packaging-and-compatibility"></a>
<a name="conformance-evidence"></a>

Install the matching SDK from your checkout:

```bash
python -m pip install -e sdk/provider/python
python examples/hello_provider/run_example.py --workspace ./provider-demo
```

The Python beta SDK exports public contracts from `nous_provider.runtime`.
Controller, Node and CLI belong to `apeir-distribution`; existing `nous`,
`nous_runtime` and `NOUS_*` names remain compatible. See
[Compatibility](COMPATIBILITY_MATRIX.md) before changing a public interface.

### MCP access to the existing Runtime

Connect an MCP client through the [MCP integration guide](MCP_INTEGRATION.md).
It covers the stdio bridge, authentication, permission policy and original-task
recovery. The bridge exposes existing Runtime operations rather than a separate
executor.

## Examples and code navigation

[Examples](../../examples/README.md) lists prerequisites and runnable commands.
The [code map](RUNTIME_MODULE_MAP.md#current-code-entry-points) locates the CLI,
API, Gateway, Workflow, Governance, Work, Evidence, Node/Mesh, Studio and SDK.

## Development and tests

<a name="ci-scope-and-measured-cost"></a>
<a name="supported-development-environment"></a>

Use an executable CPython interpreter, writable checkout and temporary storage,
a named user and a resolvable hostname. Linux containers running process lifecycle
tests need `--init` or an equivalent reaper. Keep `HOME` unchanged; use
`NOUS_WORKSPACE_ROOT` when a test requires a separate workspace.

Install development dependencies and follow the checks in
[CONTRIBUTING](../../CONTRIBUTING.md). For Studio:

```bash
cd desktop
npm run typecheck
npm run lint
npm test
npx playwright install --with-deps chromium
npm run test:e2e
```

`APEIR_TEST_PYTHON` selects the interpreter for browser tests. Those tests start
their own model-free Runtime processes; native installation has a separate
[release runbook](../acceptance/RELEASE_RUNBOOK.md).

<a name="scheduling-boundary"></a>
<a name="experiment-evidence"></a>
<a name="current-boundary"></a>
<a name="m36-validation-record"></a>
<a name="canonical-work-read-correction"></a>

## Reference

[HTTP API](API_REFERENCE.md) · [CLI](CLI_REFERENCE.md) ·
[Provider SDK](PROVIDER_DEVELOPMENT.md) · [Extension schemas](../../spec/extensions/v1/README.md)

For execution or permission changes, read the [architecture contracts](../architecture/README.md),
including [state ownership and recovery](../architecture/STATE_OWNERSHIP.md#failure-and-recovery).
[ROADMAP](../../ROADMAP.md) tracks current status;
[Engineering Review](../acceptance/ENGINEERING_REVIEW.md) retains dated tests,
build records and historical SDK audits.
