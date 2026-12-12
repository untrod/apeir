# Quick Start / 快速开始

Choose how you want to run APEIR. No model account is needed to open files,
arrange Studio or try the model-free examples.

| Path | You need | Start here |
| --- | --- | --- |
| Windows app | Windows x64 or ARM64, WebView2 | [Install Setup or use Portable](INSTALL_WINDOWS.md) |
| Source Preview | Python 3.10+ and a browser | [Install the wheel](#source-preview); no Node.js or Rust needed |
| Developer Setup | Git, Python 3.10+, Node.js 22.19+ | [Run from source](#developer-setup) |

Windows 用户直接选择安装版或 Portable；开发者可以安装 Python 包，也可以从源码运行。
模型、扩展和设备按需配置，不影响先打开工作台。

## Native Installation

[Download x64](https://github.com/untrod/apeir/actions/runs/48972504418/artifacts/16617428841) ·
[Download ARM64](https://github.com/untrod/apeir/actions/runs/48972501836/artifacts/16618890340)

Extract the downloaded bundle, then open its Setup installer. For Portable,
extract the included Portable ZIP and open `APEIR-Portable/APEIR.exe`.
[Installation guide](INSTALL_WINDOWS.md) covers verification, first launch and
updates. GitHub sign-in is required to download these unsigned packages.
Windows 10 installation testing is pending on physical hardware.

## Source Preview

### Download matching packages

Download both artifacts from the same build and extract them into separate
folders, named `runtime` and `frontend` here:

- [Runtime wheel](https://github.com/untrod/apeir/actions/runs/48972395748/artifacts/16615787862)
- [Built Studio](https://github.com/untrod/apeir/actions/runs/48972395748/artifacts/16615797707)

These packages use source revision `a169fb87d6ad809ce5d8e6a51ed71c1c15d3b9f6`.
GitHub sign-in is required. Check the [download metadata](#download-metadata)
for hashes and retention dates. If either download is unavailable, follow
[Developer Setup](#developer-setup) to run Studio and the Runtime from source.

Before installing, run this from each extracted folder to check its contents:

```bash
python -c "import hashlib,pathlib,sys; r=pathlib.Path('.'); rows=[s.split('  ',1) for s in (r/'SHA256SUMS.txt').read_text().splitlines()]; bad=[p for h,p in rows if hashlib.sha256((r/p).read_bytes()).hexdigest()!=h]; print('SHA-256 mismatch' if bad else 'SHA-256 OK'); sys.exit(bool(bad))"
```

### Install the Runtime

From the parent folder containing `runtime` and `frontend`:

```bash
python -m venv .venv
```

Activate it with `source .venv/bin/activate` on Linux/macOS, or
`.\.venv\Scripts\Activate.ps1` in Windows PowerShell. Then:

```bash
python -m pip install ./runtime/apeir_distribution-0.1.0rc1-py3-none-any.whl
apeir version
mkdir my-project
cd my-project
apeir --no-intelligence runtime-api start
```

Leave the terminal open. `--no-intelligence` starts without model calls;
configuration is preserved, but inference is disabled for this process.

### Open Studio

Open a second terminal in the parent folder and activate the same virtual
environment. Serve the downloaded frontend:

```bash
python -m http.server 5186 --bind 127.0.0.1 --directory frontend/app
```

Open `http://127.0.0.1:5186` and [connect to the Runtime](#model-free-runtime-api-and-source-interface).
Stop both foreground servers with Ctrl+C when finished.

## Developer Setup

```bash
git clone https://github.com/untrod/apeir.git
cd apeir
python -m venv .venv
```

Activate the environment as above, then install and start the Runtime:

```bash
python -m pip install -e .
apeir version
apeir --no-intelligence runtime-api start
```

In a second terminal, start Studio from the checkout:

```bash
cd desktop
npm ci
npm run dev -- --host 127.0.0.1
```

Open the address Vite prints. Rust and platform SDKs are needed only when
building the native application. For tests and contribution rules, see
[CONTRIBUTING](../../../CONTRIBUTING.md).

<a name="development-and-optional-components"></a>

## Model-free Runtime API and source interface

In browser Studio, open **Workspace → Operations Console → Controller
connection**. Enter `http://127.0.0.1:8770` as the API URL.

From another activated terminal in the same project directory:

```bash
apeir runtime-api status --json
apeir runtime-api token-path
```

The second command prints the protected session file's path. Read the local
file privately, paste its token into **Service session token**, and connect.
Set the URL first; changing it clears the token field. This session token is
for the Runtime connection, not a model API key.

The native app manages its local connection automatically.

### Configure a model

Open **Settings → Models & credentials**. Save a key under **API keys**, then
add a connection under **Models** and select that saved key. Local model
services use their supported endpoint. The browser interface uses credentials
configured on the Controller host.

A model-free process must be restarted in normal mode with its authenticated
Kernel before inference can run. Follow [Models and Providers](../guides/PROVIDER_GUIDE.md)
for supported protocols, cloud/local configuration and connection tests.

## First inspection

```bash
apeir --no-intelligence status
apeir --no-intelligence capability list
apeir --no-intelligence provider list
```

An empty catalog means no entries have been configured yet.

## First verified execution

Try the included simulated-device example in a separate directory:

```bash
apeir demo --workspace ./demo-match --phase prepare --json
apeir demo --workspace ./demo-match --phase resume --approve-once --json
```

The first command waits for approval. The second approves the pending change,
resumes it and checks the result. This example uses a simulated device.
[Hello Runtime](../../../examples/hello_runtime/README.md) also covers refusal
and recovery after a lost response.

## Public SDK examples

From a source checkout:

```bash
python -m pip install -e sdk/provider/python
python examples/hello_provider/run_example.py --workspace ./provider-demo
python examples/hello_skill/run_example.py --workspace ./skill-demo
```

[Hello Provider](../../../examples/hello_provider/README.md) implements a
read-only adapter; [Hello Skill](../../../examples/hello_skill/README.md) installs
and loads instructions. For a Studio widget, start with
[System Monitor](../../../examples/studio_system_monitor/README.md).

<a name="using-the-workbench"></a>
<a name="workspace-developer-panel"></a>
<a name="task-and-artifact-evidence"></a>
<a name="inspect-model-context"></a>
<a name="environment-workbench"></a>

## Using the workbench

[Project files and diffs](../guides/USER_GUIDE.md#reviewing-workspace-changes) ·
[Workflow](../guides/WORKFLOW_GUIDE.md) ·
[Task activity](../guides/USER_GUIDE.md#watching-a-request) ·
[Context and usage](../guides/CONTEXT_AND_USAGE.md) ·
[Controlled tests](../guides/USER_GUIDE.md#professional-workbench)

## Troubleshooting and feedback

If startup fails, run `apeir doctor` and check [Troubleshooting](TROUBLESHOOTING.md).
For a lost response, inspect the original task before submitting it again.
Report the version, command and error in an [Issue](https://github.com/untrod/apeir/issues);
remove credentials and personal paths first. Security reports follow
[SECURITY](../../../SECURITY.md).

## Download metadata

Version **0.1.0-rc1** (`0.1.0rc1` in Python). Windows packages include Setup,
Portable, `SHA256SUMS.txt` and source/build manifests. Source Preview includes
a Runtime wheel, built frontend and their checksums.

| Package | Source revision | Available until (UTC) |
| --- | --- | --- |
| [Runtime wheel](https://github.com/untrod/apeir/actions/runs/48972395748/artifacts/16615787862) | `a169fb87d6ad809ce5d8e6a51ed71c1c15d3b9f6` | 2026-12-19 12:14 |
| [Browser Studio](https://github.com/untrod/apeir/actions/runs/48972395748/artifacts/16615797707) | `a169fb87d6ad809ce5d8e6a51ed71c1c15d3b9f6` | 2026-12-19 12:13 |
| [Windows x64](https://github.com/untrod/apeir/actions/runs/48972504418/artifacts/16617428841) | `a169fb87d6ad809ce5d8e6a51ed71c1c15d3b9f6` | 2026-12-26 13:03 |
| [Windows ARM64](https://github.com/untrod/apeir/actions/runs/48972501836/artifacts/16618890340) | `a169fb87d6ad809ce5d8e6a51ed71c1c15d3b9f6` | 2026-12-26 13:12 |

Each row gives the source embedded in that package. The Windows candidate and
Source Preview use the same file tree. The ZIP downloads are expiring Actions
artifacts. Public GitHub Releases are pending.

<details>
<summary>File checksums / SHA-256</summary>

For Source Preview files, use the `SHA256SUMS.txt` in each extracted artifact.
The Windows file hashes below apply after extraction:

| File | SHA-256 |
| --- | --- |
| `APEIR_0.1.0-rc1_x64-setup.exe` | `4f6ad2eca471fe91a1db525fa21c02948792f330062c3d5e79c994e590f55417` |
| `APEIR-Portable-0.1.0-rc1-windows-x64.zip` | `ea8a4abd90a869841c00e531a8778a0ea524b0492c4723830a6fe06775d9af09` |
| `APEIR_0.1.0-rc1_arm64-setup.exe` | `45867ad92f18e72ed77551d2ec9c12365da9bf75aa8c4f2636d65e56f832652c` |
| `APEIR-Portable-0.1.0-rc1-windows-arm64.zip` | `1e59398beb04c75f38a4ca5f9c6da8f53cc14cfb9d7b82cfef87673963482e01` |

Outer artifact ZIP hashes, before extraction:

| Artifact | SHA-256 |
| --- | --- |
| Runtime | `9e17c84dbc68b3ed0a15d765efda3678e8c616cad3cca924beec748744426e19` |
| Browser Studio | `5b01875587ee7b999328f2a850d168784edabe93b1941b96c3702f751f4c715c` |
| Windows x64 | `fa80852daabfaedc9fac9716cbe2c9c466482e32f85254eab6343727bbe8ee86` |
| Windows ARM64 | `d513ee5fd1697bd682dc9d087c85de84148ec9ade202546cb9e6e97dcbc6447f` |

Stop on a checksum mismatch. Build verification and platform test records are
kept in [Engineering Review](../../acceptance/ENGINEERING_REVIEW.md);
[platform support](../platform/PLATFORM_SUPPORT_POLICY.md) describes the tested
operating systems. Windows 10 installation, signing and public release review
remain pending for these packages.

</details>
