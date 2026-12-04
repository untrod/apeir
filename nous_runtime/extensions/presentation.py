"""Restricted Studio host over the existing Extension Registry and Runtime.

Only declarative data is admitted. This service neither executes package code
nor turns installation/presentation enablement into a Capability grant.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import replace
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import uuid

from nous_runtime.extensions.adapters import ExtensionInspector
from nous_runtime.extensions.models import ExtensionManifest
from nous_runtime.extensions.presentation_contract import (
    FIELDS,
    WORKFLOW_FIELDS,
    component_type,
    host_contract,
    validate_presentation,
)
from nous_runtime.extensions.registry import ExtensionRegistry
from nous_runtime.security.private_files import validate_private_database_path


_MAX_STUDIO_PACKAGES = 64


def _json_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("Duplicate manifest field")
        value[key] = item
    return value


def _nonfinite(value):
    raise ValueError("Nonfinite manifest number")


class StudioExtensionHost:
    """Presentation adapter; Registry/Governance/Workflow remain their owners."""

    def __init__(self, root: str | Path, *, authorization_context=None):
        self.root = Path(root).expanduser().resolve()
        self._authorization_context = authorization_context
        # Reuse static private-state path admission. No guarantee is made against
        # a trusted OS owner replacing paths after admission.
        for directory in (
            self.root / ".nous",
            self.root / ".nous" / "extensions",
            self.root / ".nous" / "artifacts",
        ):
            validate_private_database_path(directory / ".studio-path-admission")
        self.registry = ExtensionRegistry(self.root / ".nous" / "extensions")

    @contextmanager
    def _staged(self, source_manifest: str):
        if (
            not isinstance(source_manifest, str)
            or not 1 <= len(source_manifest.encode("utf-8")) <= 128 * 1024
        ):
            raise ValueError("A UTF-8 manifest of at most 128 KiB is required")
        value = json.loads(
            source_manifest, object_pairs_hook=_json_object, parse_constant=_nonfinite
        )
        allowed = {
            "schema",
            "extension_id",
            "version",
            "description",
            "source_format",
            "compatibility_level",
            "kinds",
            "skills",
            "tools",
            "capabilities",
            "entry_points",
            "dependencies",
            "license",
            "metadata",
            "provenance",
        }
        if not isinstance(value, dict) or set(value) - allowed:
            raise ValueError("Unsupported native Extension manifest field")
        from nous_runtime.core.redaction import redact_sensitive_data

        if redact_sensitive_data(value) != value:
            raise ValueError("Sensitive material cannot enter a Studio package")
        required = {
            "schema",
            "extension_id",
            "version",
            "description",
            "source_format",
            "compatibility_level",
            "kinds",
        }
        if required - set(value) or any(
            not isinstance(value.get(key), str)
            for key in (
                "schema",
                "extension_id",
                "version",
                "description",
                "source_format",
            )
        ):
            raise ValueError("Invalid native UI manifest identity")
        if (
            type(value["compatibility_level"]) is not int
            or value["compatibility_level"] != 2
            or value["source_format"] != "nous-native-v1"
        ):
            raise ValueError(
                "UI packages declare native IMPORT compatibility only, not certification"
            )
        if value["kinds"] not in (["plugin"], ["template"]):
            raise ValueError("UI package kind must be plugin or template")
        for key in ("entry_points", "tools", "skills", "capabilities"):
            if not isinstance(value.get(key, []), list):
                raise ValueError("Invalid native UI manifest list")
        if not isinstance(value.get("metadata"), dict) or set(value["metadata"]) - {
            "apeir_studio",
            "publisher",
        }:
            raise ValueError("Unsupported UI package metadata")
        if "publisher" in value["metadata"] and (
            not isinstance(value["metadata"]["publisher"], str)
            or len(value["metadata"]["publisher"]) > 128
        ):
            raise ValueError("Invalid unverified publisher description")
        dependencies = value.get("dependencies", {})
        if not isinstance(dependencies, dict) or any(
            not isinstance(key, str) or not isinstance(constraint, str)
            for key, constraint in dependencies.items()
        ):
            raise ValueError(
                "UI dependencies must map extension IDs to version constraints"
            )
        for request in value.get("capabilities", []):
            if (
                not isinstance(request, dict)
                or set(request)
                - {"capability", "access", "scope", "reason", "required"}
                or any(
                    not isinstance(request.get(key), str)
                    for key in ("capability", "access")
                )
                or "required" in request
                and type(request["required"]) is not bool
                or not isinstance(request.get("scope", []), list)
                or any(not isinstance(scope, str) for scope in request.get("scope", []))
                or "reason" in request
                and not isinstance(request["reason"], str)
            ):
                raise ValueError("Invalid Studio capability request declaration")
        manifest = ExtensionManifest.from_dict(value).require_valid()
        declared = {item.capability: item.access for item in manifest.capabilities}
        if set(declared) - {
            "runtime.status.read",
            "runtime.lifecycle.read",
            "workflow.summary.read",
            "workflow.run",
        }:
            raise ValueError("Unsupported Studio permission request")

        def has_action(view):
            return view["kind"] == "action" or any(
                has_action(child) for child in view.get("children", [])
            )

        for contribution in manifest.metadata["apeir_studio"]["contributions"]:
            if (
                has_action(contribution["view"])
                and declared.get("workflow.run") != "execute"
            ):
                raise ValueError(
                    "Workflow action requires its explicit execute request; it is not a grant"
                )
            for source in contribution.get("subscriptions", []):
                if (
                    declared.get(
                        {
                            "runtime.status": "runtime.status.read",
                            "runtime.lifecycle": "runtime.lifecycle.read",
                            "workflow.summary": "workflow.summary.read",
                        }[source]
                    )
                    != "read"
                ):
                    raise ValueError(
                        "A data subscription requires its explicit read request; it is not a grant"
                    )
        if (
            "apeir_studio" not in manifest.metadata
            or manifest.entry_points
            or manifest.tools
            or manifest.skills
        ):
            raise ValueError(
                "This importer accepts declarative UI manifests without executable entry points or tools"
            )
        if len(manifest.capabilities) > 32 or len(manifest.dependencies) > 16:
            raise ValueError("Studio package declaration exceeds its bounds")
        with tempfile.TemporaryDirectory(prefix="apeir-studio-package-") as folder:
            path = Path(folder)
            (path / "nous.extension.json").write_text(source_manifest, encoding="utf-8")
            inspected = ExtensionInspector().inspect(path)
            yield path, inspected

    def _dependencies(self, manifest):
        from packaging.specifiers import SpecifierSet
        from packaging.version import Version

        for extension_id, constraint in manifest.dependencies.items():
            dependency = self.registry.verify(extension_id)
            record = self.registry.get_record(extension_id) or {}
            if record.get("state") == "revoked":
                raise PermissionError("Required extension is revoked")
            specifier = (
                constraint
                if any(marker in constraint for marker in "<>=!~")
                else "==" + constraint
            )
            if Version(dependency.version) not in SpecifierSet(specifier):
                raise ValueError("Required extension version is incompatible")

    @contextmanager
    def _staged_tools(self, source_manifest):
        """Inspect data-only MCP/OpenAPI input, never run or discover a server."""
        from nous_runtime.core.redaction import redact_sensitive_data
        from urllib.parse import urlsplit

        if (
            not isinstance(source_manifest, str)
            or not 1 <= len(source_manifest.encode("utf-8")) <= 128 * 1024
        ):
            raise ValueError("A UTF-8 manifest of at most 128 KiB is required")
        value = json.loads(
            source_manifest, object_pairs_hook=_json_object, parse_constant=_nonfinite
        )
        if not isinstance(value, dict) or redact_sensitive_data(value) != value:
            raise ValueError(
                "Tool configuration must be an object without embedded credentials"
            )
        # Inspect executable endpoints, not documentation links or schema examples.
        # Query values belong in the declared operation parameters, and secrets
        # stay in protected references instead of endpoint strings.
        endpoints = []
        mcp_servers = value.get("mcpServers", {})
        if isinstance(mcp_servers, dict):
            endpoints.extend(
                server.get("url")
                for server in mcp_servers.values()
                if isinstance(server, dict)
            )
        operations = [value]
        paths = value.get("paths", {})
        if isinstance(paths, dict):
            for item in paths.values():
                if isinstance(item, dict):
                    operations.append(item)
                    operations.extend(
                        item[method]
                        for method in (
                            "get",
                            "head",
                            "post",
                            "put",
                            "patch",
                            "delete",
                            "options",
                            "trace",
                        )
                        if isinstance(item.get(method), dict)
                    )
        for operation in operations:
            servers = operation.get("servers", [])
            if isinstance(servers, list):
                endpoints.extend(
                    server.get("url") for server in servers if isinstance(server, dict)
                )
        for field in endpoints:
            if not isinstance(field, str):
                continue
            url = urlsplit(field)
            if (
                url.username
                or url.password
                or url.query
                or url.fragment
                or url.scheme not in {"https", "http"}
            ):
                raise ValueError(
                    "Tool endpoint URLs must use HTTP(S) without embedded credentials, query or fragment"
                )
        with tempfile.TemporaryDirectory(prefix="apeir-studio-tools-") as temporary:
            path = Path(temporary) / "tools.json"
            path.write_text(source_manifest, encoding="utf-8")
            manifest = ExtensionInspector().inspect(path).require_valid()
            if (
                manifest.source_format not in {"mcp-config", "openapi-3"}
                or "apeir_studio" in manifest.metadata
            ):
                raise ValueError(
                    "Only MCP configuration and OpenAPI documents are accepted"
                )
            if any(tool.protocol not in {"mcp", "openapi"} for tool in manifest.tools):
                raise ValueError("Unsupported tool protocol")
            if manifest.source_format == "openapi-3" and not manifest.tools:
                raise ValueError("OpenAPI document declares no supported operations")
            if manifest.source_format == "mcp-config":
                if len(manifest.entry_points) != 1:
                    raise ValueError(
                        "Studio tool packages require exactly one MCP server"
                    )
                manifest = replace(
                    manifest, version=self.registry.mcp_import_revision(manifest)
                )
            yield path, manifest

    def review(self, source_manifest, *, tool_package=False):
        stage = self._staged_tools if tool_package else self._staged
        with stage(source_manifest) as (_, manifest):
            previous = self.registry.get_record(manifest.extension_id) or {}
            self._check_existing(manifest, previous, tool_package=tool_package)
            self._dependencies(manifest)
            return {
                "manifest": manifest.to_dict(),
                "digest": manifest.provenance.digest,
                "extension_id": manifest.extension_id,
                "version": manifest.version,
                "previous_digest": previous.get("digest", ""),
                "previous_version": previous.get("version", ""),
                "review_state": "REVIEW_REQUIRED",
                "publisher_trust": "UNVERIFIED",
                "executable_ui": "BLOCKED",
                "authority": "none",
            }

    def install(
        self,
        source_manifest,
        *,
        expected_digest,
        expected_previous_digest,
        before_publish=None,
        tool_package=False,
    ):
        from nous_runtime.artifact.content_store import ContentAddressedArtifactStore
        from nous_runtime.artifact.models import ArtifactType

        stage = self._staged_tools if tool_package else self._staged
        record_view = self.tool_record if tool_package else self.record
        with (
            stage(source_manifest) as (path, manifest),
            self.registry._writer_lock(),
        ):
            digest = manifest.provenance.digest
            if digest != expected_digest:
                raise PermissionError("Package differs from the reviewed digest")
            previous = self.registry.get_record(manifest.extension_id) or {}
            self._check_existing(manifest, previous, tool_package=tool_package)
            if previous.get("digest", "") != expected_previous_digest:
                raise PermissionError(
                    "Installed version changed; review the package again"
                )
            if not previous:
                if tool_package:
                    from nous_runtime.extensions.work_tools import (
                        work_extension_records,
                    )

                    installed_count = len(work_extension_records(self.root)["records"])
                else:
                    installed_count = len(self.records()[0])
                if installed_count >= _MAX_STUDIO_PACKAGES:
                    raise ValueError(
                        "Studio package limit reached; remove a package before installing another"
                    )
            self._dependencies(manifest)
            if before_publish is not None:
                before_publish()
            if previous.get("digest") == digest:
                self.registry.verify(manifest.extension_id)
                return record_view(manifest.extension_id)
            store = ContentAddressedArtifactStore(self.root / ".nous" / "artifacts")
            artifact = store.store_bytes(
                source_manifest.encode("utf-8"),
                artifact_type=ArtifactType.SOURCE_BUNDLE,
                name="studio-tool-config.json"
                if tool_package
                else "studio-ui-manifest.json",
                media_type="application/vnd.apeir.extension-config+json"
                if tool_package
                else "application/vnd.apeir.studio-ui+json",
                produced_by="apeir.studio-extension-host",
                metadata={
                    "extension_id": manifest.extension_id,
                    "version": manifest.version,
                    "package_digest": digest,
                    "authority": "none",
                },
            )
            reference = artifact["artifact"]["digest"]
            attempt_owner = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
            installed_owner = self._pin_owner(
                ("tools:" if tool_package else "") + manifest.extension_id
            )
            store.pin(reference, reason="installed-declarative-ui", owner=attempt_owner)
            published = retained = False
            try:
                self.registry.install(
                    path, artifact_ref=reference, before_publish=before_publish
                )
                published = True
                store.pin(
                    reference, reason="installed-declarative-ui", owner=installed_owner
                )
                retained = True
            finally:
                if not published or retained:
                    store.unpin(reference, owner=attempt_owner)
            old_ref = previous.get("artifact_ref")
            if old_ref and old_ref != reference:
                store.unpin(old_ref, owner=installed_owner)
        return record_view(manifest.extension_id)

    def tool_record(self, extension_id):
        from nous_runtime.extensions.work_tools import work_extension_records

        rows = work_extension_records(self.root, extension_id=extension_id)
        return next(
            row for row in rows["records"] if row["extension_id"] == extension_id
        )

    def _check_existing(self, manifest, previous, *, tool_package=False):
        if previous:
            old = self.registry.verify(manifest.extension_id)
            if (
                "apeir_studio" in old.metadata
            ) == tool_package or old.source_format != manifest.source_format:
                raise PermissionError(
                    "An extension kind or protocol change requires an explicit migration"
                )
            if (
                old.version == manifest.version
                and previous["digest"] != manifest.provenance.digest
            ):
                raise ValueError("Studio version already refers to different content")
            if previous.get("state") == "revoked":
                raise PermissionError(
                    "Revoked UI identity requires explicit authority restoration"
                )

    @staticmethod
    def _pin_owner(extension_id):
        return hashlib.sha256(("studio-ui:" + extension_id).encode()).hexdigest()

    def configure(
        self,
        extension_id,
        *,
        enabled,
        expected_digest,
        expected_version,
        before_publish=None,
    ):
        self.registry.set_presentation_enabled(
            extension_id,
            enabled,
            expected_digest=expected_digest,
            expected_version=expected_version,
            before_publish=before_publish,
        )
        return self.record(extension_id)

    def remove(
        self, extension_id, *, expected_digest, expected_version, before_remove=None
    ):
        from nous_runtime.artifact.content_store import ContentAddressedArtifactStore

        with self.registry._writer_lock():
            self.record(
                extension_id
            )  # A presentation API cannot uninstall another extension kind.
            previous = self.registry.get_record(extension_id) or {}
            removed = self.registry.remove(
                extension_id,
                expected_digest=expected_digest,
                expected_version=expected_version,
                before_remove=before_remove,
            )
            if removed and previous.get("artifact_ref"):
                ContentAddressedArtifactStore(self.root / ".nous" / "artifacts").unpin(
                    previous["artifact_ref"], owner=self._pin_owner(extension_id)
                )
            return {"removed": removed, "extension_id": extension_id}

    def record(self, extension_id):
        manifest = self.registry.verify(extension_id)
        record = self.registry.get_record(extension_id) or {}
        ui = validate_presentation(manifest.metadata["apeir_studio"])
        return {
            "extension_id": extension_id,
            "version": manifest.version,
            "digest": record["digest"],
            "enabled": record.get("presentation_enabled") is True
            and record.get("state") != "revoked",
            "state": record.get("state"),
            "authority": record.get("authority", "none"),
            "granted_capabilities": record.get("granted_capabilities", []),
            "signature_status": record.get("signature_status", "Unknown"),
            "publisher_trust": "UNVERIFIED",
            "artifact_ref": record.get("artifact_ref", ""),
            "contributions": [
                {**item, "type": component_type(extension_id, item["id"])}
                for item in ui["contributions"]
            ],
        }

    def records(self):
        result, diagnostics = [], []
        for record in self.registry.list():
            extension_id = record["extension_id"]
            try:
                manifest = self.registry.verify(extension_id)
                if "apeir_studio" in manifest.metadata:
                    if len(result) >= _MAX_STUDIO_PACKAGES:
                        raise ValueError(
                            "Studio extension index exceeds its bounded profile"
                        )
                    result.append(self.record(extension_id))
            except (ValueError, OSError, PermissionError) as error:
                diagnostics.append(
                    {
                        "extension_id": extension_id,
                        "state": "BLOCKED",
                        "reason": type(error).__name__,
                    }
                )
        return result, diagnostics

    def _contribution(self, component, expected_digest):
        for record in self.registry.list():
            extension_id = record["extension_id"]
            # Stable presentation identity is not a resource or permission grant.
            if not component.startswith(
                "ui:" + hashlib.sha256(extension_id.encode()).hexdigest()[:32] + ":"
            ):
                continue
            current = self.record(extension_id)
            if current["digest"] != expected_digest or not current["enabled"]:
                raise PermissionError("Extension is changed, disabled or revoked")
            contribution = next(
                (
                    item
                    for item in current["contributions"]
                    if item["type"] == component
                ),
                None,
            )
            if contribution is None:
                raise PermissionError("Extension contribution is unavailable")
            return current, contribution
        raise PermissionError("Extension contribution is not installed")

    @staticmethod
    def _status():
        from nous_runtime.api.routes import handle_status

        response = handle_status()
        if not response.get("ok"):
            raise RuntimeError("Authoritative Runtime status is unavailable")
        source = response["data"]
        kernel = source.get("kernel") or {}
        values = {
            key: source.get(key) for key in FIELDS if not key.startswith("kernel_")
        }
        values.update(
            kernel_state=kernel.get("state"), kernel_ready=kernel.get("ready")
        )
        return {
            key: value
            if value is None or type(value) in {bool, int, float, str}
            else None
            for key, value in values.items()
        }

    def read_data(self, component, expected_digest, source):
        with self.registry._writer_lock():
            _, contribution = self._contribution(component, expected_digest)
            if source not in contribution.get("subscriptions", []):
                raise PermissionError("Data source was not declared")
            if source == "workflow.summary":
                return self._workflow_source()
            if source != "runtime.status":
                raise ValueError(
                    "Use the allowed-events interface for lifecycle events"
                )
            return {
                "source": source,
                "values": self._status(),
                "received_at": datetime.now(timezone.utc).isoformat(),
                "execution_scope": "runtime-service",
                "verification": "NOT_PHYSICAL_VERIFICATION",
            }

    def _workflow_summary(self):
        from nous_runtime.api.workflow_routes import handle_workflow_catalog, workspace

        if workspace() != self.root:
            raise PermissionError("Workflow data belongs to another workspace")
        # Reuse the original API admission and identity-checked durable records.
        # No workflow is submitted and no inputs/results/IDs enter presentation.
        response = handle_workflow_catalog(
            authorization_context=self._authorization_context
        )
        if response.get("ok") is not True:
            raise RuntimeError("Authoritative Workflow data is unavailable")
        data = response["data"]
        runs, limit = data["runs"], data["limit"]
        if (
            not isinstance(runs, list)
            or type(limit) is not int
            or limit != 100
            or len(runs) > limit
        ):
            raise ValueError("Invalid Workflow summary window")
        values = dict.fromkeys(WORKFLOW_FIELDS, 0)
        values.update(runs_sampled=len(runs), sample_limit=limit)
        for run in runs:
            key = f"{run['state']}_runs"
            if key not in WORKFLOW_FIELDS - {"runs_sampled", "sample_limit"}:
                raise ValueError("Invalid persisted Workflow state")
            values[key] += 1
        return values

    def _workflow_source(self, *, allow_denied=False):
        state, values = "READY", None
        try:
            values = self._workflow_summary()
        except PermissionError:
            if not allow_denied:
                raise
            state = "BLOCKED"
        except Exception:
            # Storage and adapter failures can contain private paths/results.
            # Missing data is never converted to a zero-count success.
            state = "UNAVAILABLE"
        return {
            "source": "workflow.summary",
            "status": state,
            "values": values,
            "window": "latest-100-recorded-runs",
            "unit": "runs",
            "received_at": datetime.now(timezone.utc).isoformat(),
            "execution_scope": "runtime-service",
            "verification": "NOT_PHYSICAL_VERIFICATION",
        }

    def read_events(self, component, expected_digest):
        from nous_runtime.events.bus import get_event_bus

        with self.registry._writer_lock():
            _, contribution = self._contribution(component, expected_digest)
            if "runtime.lifecycle" not in contribution.get("subscriptions", []):
                raise PermissionError("Lifecycle events were not declared")
            events = []
            for event_type in contribution.get("events", []):
                for event in get_event_bus(str(self.root)).query(
                    event_type=event_type, limit=16
                ):
                    events.append(
                        {
                            key: event.get(key)
                            for key in ("event_id", "event_type", "source", "timestamp")
                        }
                    )
            return {
                "events": sorted(events, key=lambda event: event["timestamp"] or "")[
                    -32:
                ]
            }

    def view(self):
        from nous_runtime.extensions.work_tools import work_extension_records

        with self.registry._writer_lock():
            records, diagnostics = self.records()
            status = None
            if any(
                record["enabled"]
                and any(
                    "runtime.status" in item.get("subscriptions", [])
                    for item in record["contributions"]
                )
                for record in records
            ):
                status = self._status()
            return {
                "extensions": records,
                "tool_extensions": work_extension_records(self.root),
                "diagnostics": diagnostics,
                "status": status,
                "contract": host_contract(),
                "sources": {
                    "workflow.summary": self._workflow_source(allow_denied=True)
                }
                if any(
                    record["enabled"]
                    and any(
                        "workflow.summary" in item.get("subscriptions", [])
                        for item in record["contributions"]
                    )
                    for record in records
                )
                else {},
                "received_at": datetime.now(timezone.utc).isoformat(),
                "executable_ui": "BLOCKED",
                "execution_scope": "runtime-service",
                "verification": "NOT_PHYSICAL_VERIFICATION",
            }

    @staticmethod
    def _action_params(contribution, action):
        def actions(view):
            return ([view] if view.get("kind") == "action" else []) + [
                found for child in view.get("children", []) for found in actions(child)
            ]

        candidates = [
            item for item in actions(contribution["view"]) if item["action"] == action
        ]
        if len(candidates) != 1 or action != "workflow.run":
            raise PermissionError(
                "Action was not uniquely declared by this contribution"
            )
        return candidates[0]["params"]

    def action_reference(self, component, expected_digest, action):
        with self.registry._writer_lock():
            _, contribution = self._contribution(component, expected_digest)
            params = self._action_params(contribution, action)
            return {"workflow_id": params["workflow_id"], "version": params["version"]}

    def request_action(self, component, expected_digest, action, *, idempotency_key):
        from nous_runtime.workflow import WorkflowRuntime
        from nous_runtime.workflow.store import WorkflowStore

        if (
            not isinstance(idempotency_key, str)
            or not idempotency_key
            or len(idempotency_key) > 128
        ):
            raise ValueError("An original idempotency key is required")
        with self.registry._writer_lock():
            _, contribution = self._contribution(component, expected_digest)

            params = self._action_params(contribution, action)
            runtime = WorkflowRuntime(str(self.root))
            definition = runtime.store.get_definition(
                params["workflow_id"], params["version"]
            )
            if definition is None:
                raise ValueError("Original Workflow definition is not registered")
            runtime.compiler.validate(definition)
            if not 1 <= len(definition.steps) <= 64:
                raise PermissionError(
                    "Workflow exceeds the bounded Studio host profile"
                )
            for step in definition.steps:
                handler, policy = runtime._handler(step)
                if (
                    handler != runtime._builtin_handler
                    or policy.contract is None
                    or policy.contract.side_effect_class != "none"
                    or step.action
                    or step.condition
                    or step.compensation
                ):
                    raise PermissionError(
                        "This Studio action requires a bound pure Workflow host"
                    )
            run = runtime.start(
                definition.workflow_id,
                definition.version,
                params.get("inputs", {}),
                idempotency_key=idempotency_key,
            )
            result = WorkflowStore._run_dict(run)
            result["inputs"] = {
                key: value
                for key, value in run.inputs.items()
                if not key.startswith("_")
            }
            return {
                **result,
                "execution_scope": "runtime-service",
                "verification": "NOT_PHYSICAL_VERIFICATION",
            }
