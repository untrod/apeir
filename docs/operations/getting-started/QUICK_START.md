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

[Download x64](https://github.com/untrod/apeir/actions/runs/46463797071/artifacts/15404149048) ·
[Download ARM64](https://github.com/untrod/apeir/actions/runs/46464423237/artifacts/15406426349)

Extract the downloaded bundle, then open its Setup installer. For Portable,
extract the included Portable ZIP and open `APEIR-Portable/APEIR.exe`.
[Installation guide](INSTALL_WINDOWS.md) covers verification, first launch and
updates. GitHub sign-in is required to download these unsigned packages.
Windows 10 installation testing is pending on physical hardware.

## Source Preview

### Download matching packages

Download both artifacts from the same build and extract them into separate
folders, named `runtime` and `frontend` here:

- [Runtime wheel](https://github.com/untrod/apeir/actions/runs/47381087711/artifacts/15863294017)
- [Built Studio](https://github.com/untrod/apeir/actions/runs/47381087711/artifacts/15865345931)

These packages use source revision `eed67d4fa77ce2585ef8b642417db42256b91c2c`.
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
| [Runtime wheel](https://github.com/untrod/apeir/actions/runs/47381087711/artifacts/15863294017) | `eed67d4fa77ce2585ef8b642417db42256b91c2c` | 2026-12-11 17:02 |
| [Browser Studio](https://github.com/untrod/apeir/actions/runs/47381087711/artifacts/15865345931) | `eed67d4fa77ce2585ef8b642417db42256b91c2c` | 2026-12-11 17:01 |
| [Windows x64](https://github.com/untrod/apeir/actions/runs/46463797071/artifacts/15404149048) | `02ff7c327b5332603d4da12de302be31e1e3eac9` | 2026-12-14 17:33 |
| [Windows ARM64](https://github.com/untrod/apeir/actions/runs/46464423237/artifacts/15406426349) | `02ff7c327b5332603d4da12de302be31e1e3eac9` | 2026-12-14 17:49 |

Each row gives the source embedded in that package. These are expiring Actions
artifacts. Public GitHub Releases are pending.

<details>
<summary>File checksums / SHA-256</summary>

For Source Preview files, use the `SHA256SUMS.txt` in each extracted artifact.
The Windows file hashes below apply after extraction:

| File | SHA-256 |
| --- | --- |
| `APEIR_0.1.0-rc1_x64-setup.exe` | `784de3ecb52854bb0e722a0e3a7210362b933972a4f5b5a09320c025734c7e8d` |
| `APEIR-Portable-0.1.0-rc1-windows-x64.zip` | `8dde8ea97cbb3e05441728f27d5b9e2c4a236b1b3635a6d1163fc5fa26a428cd` |
| `APEIR_0.1.0-rc1_arm64-setup.exe` | `680b876820150694655131c1b6e833fe83ff13ef0076545e71b28180011681de` |
| `APEIR-Portable-0.1.0-rc1-windows-arm64.zip` | `3ff53f5f30859947ad4ff438f089885fbf2be1e3a6d21841bf063951fca93000` |

Outer artifact ZIP hashes, before extraction:

| Artifact | SHA-256 |
| --- | --- |
| Runtime | `c8fb98c79c54de5d5b94bdb7de9e81018511a86dd15957e81f834808f47b64fe` |
| Browser Studio | `c5feead0e142e4c0b21de3ea71b7eda720a8d48389eda6259c9a307508be9c94` |
| Windows x64 | `ff1bfcf867866a728a252d2eee3e4915f84197fb74777d322569c57336fa4624` |
| Windows ARM64 | `b69782dbf25ce13079213ace847f154cff0ce5f994548fc6497e96f9efc7b042` |

Stop on a checksum mismatch. Build verification and platform test records are
kept in [Engineering Review](../../acceptance/ENGINEERING_REVIEW.md);
[platform support](../platform/PLATFORM_SUPPORT_POLICY.md) describes the tested
operating systems. Windows 10 installation, signing and public release review
remain pending for these packages.

</details>
