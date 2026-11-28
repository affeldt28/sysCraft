"""Trusted controller. Repository commands execute only in Docker containers.

Only this process sees the Docker socket and installation token. Compose input is
converted to a narrow, managed configuration before Docker receives it.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import subprocess
import sys
import time
import uuid

import yaml


def component(site, role):
    raw = bytearray(hashlib.sha256(f"syscraft-hosting-v1/{site}/{role}".encode()).digest()[:16])
    raw[6] = (raw[6] & 15) | 128
    raw[8] = (raw[8] & 63) | 128
    return str(uuid.UUID(bytes=bytes(raw)))


def labels(site, role):
    return {"io.syscraft.managed": "true", "io.syscraft.project-id": site,
            "io.syscraft.resource-id": component(site, role)}


def confined(base, value, exists=True):
    path = (base / value).resolve()
    if not path.is_relative_to(base.resolve()) or (exists and not path.exists()):
        raise ValueError("Path must stay inside the repository")
    return path


def run(argv, *, env=None, timeout=90, cwd=None):
    # Never inherit Git credentials, application secrets or Compose interpolation values.
    clean = {"PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
             "HOME": "/tmp/syscraft-github-home", "COMPOSE_DISABLE_ENV_FILE": "1",
             "DOCKER_HOST": "unix://" + os.environ.get("SYSCRAFT_DOCKER_SOCKET", "/var/run/docker.sock")}
    clean.update(env or {})
    process = subprocess.Popen(argv, env=clean, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    output = bytearray()
    deadline = time.monotonic() + timeout
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            while selector.get_map():
                if time.monotonic() > deadline:
                    raise TimeoutError("Container deployment step timed out")
                for key, _ in selector.select(0.5):
                    chunk = os.read(key.fileobj.fileno(), 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                    else:
                        output.extend(chunk)
                        if len(output) > 8 * 1024 * 1024:
                            raise RuntimeError("Command output limit exceeded")
        process.wait(timeout=max(1, deadline - time.monotonic()))
    except BaseException:
        process.kill()
        process.wait()
        raise
    finally:
        process.stdout.close()
    if process.returncode:
        # Upstream errors may echo repository content or credentials. Do not return them.
        raise RuntimeError("Container deployment step failed")
    return output.decode()


def inspect(kind, identifier):
    return json.loads(run(["docker", kind, "inspect", identifier]))[0]


def verify_resources(site, resources):
    for item in resources:
        value = inspect(item["kind"], item["id"])
        actual = value.get("Config", {}).get("Labels", {}) if item["kind"] == "container" else value.get("Labels", {})
        if any(actual.get(k) != v for k, v in labels(site, item["role"]).items()):
            raise ValueError("Resource ownership does not match")


def scalar_environment(value):
    if isinstance(value, list):
        if any(not isinstance(v, str) or "=" not in v for v in value):
            raise ValueError("Environment entries must have explicit values")
        value = dict(v.split("=", 1) for v in value)
    if not isinstance(value, dict) or any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", str(k)) for k in value):
        raise ValueError("Invalid service environment")
    if any(v is None or isinstance(v, (dict, list)) or "${" in str(v) for v in value.values()):
        raise ValueError("Use literal environment values")
    return {str(k): str(v) for k, v in value.items()}


def managed_compose(raw, source, site_root, request, base=None):
    base = base or source
    site = request["id"]
    prefix = "syscraft-" + site.replace("-", "")
    if not isinstance(raw, dict) or set(raw) - {"name", "services", "volumes", "networks"}:
        raise ValueError("Unsupported Compose top-level options")
    services = raw.get("services")
    if not isinstance(services, dict) or not 1 <= len(services) <= 20:
        raise ValueError("Select between one and twenty Compose services")
    # External/custom networks and external/driver volumes would cross the site boundary.
    for value in (raw.get("volumes") or {}).values():
        if value:
            raise ValueError("Use plain named volumes; external volumes and drivers are unavailable")
    for value in (raw.get("networks") or {}).values():
        if value:
            raise ValueError("Custom and external networks are unavailable")
    result = {"services": {}, "networks": {
        "site": {"name": prefix + "-network", "labels": labels(site, "network")},
        "edge": {"external": True, "name": request["edge_network"]}}}
    roles = {}
    allowed = {"image", "build", "command", "entrypoint", "environment", "expose", "ports",
               "volumes", "depends_on", "healthcheck", "restart", "working_dir", "user", "init",
               "stop_grace_period", "networks", "labels"}
    for key, service in services.items():
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,62}", str(key)) or key == "syscraft-gateway":
            raise ValueError("Invalid service name")
        if not isinstance(service, dict) or set(service) - allowed:
            raise ValueError("Unsupported service options")
        role = "github-service-" + key
        item = {k: service[k] for k in ["command", "entrypoint", "working_dir", "user", "init", "stop_grace_period"] if k in service}
        item.update({"container_name": prefix + "-" + key, "labels": labels(site, role),
                     "networks": ["site"], "restart": request["restart"],
                     "mem_limit": str(request["memory"]) + "m", "cpus": request["cpu"],
                     "pids_limit": 256, "security_opt": ["no-new-privileges:true"]})
        if "environment" in service:
            item["environment"] = scalar_environment(service["environment"])
        if "image" in service:
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9./_:@-]{0,199}", service["image"]):
                raise ValueError("Invalid image")
            item["image"] = service["image"]
        if "build" in service:
            build = service["build"]
            build = {"context": build} if isinstance(build, str) else build
            if not isinstance(build, dict) or set(build) - {"context", "dockerfile", "args", "target"}:
                raise ValueError("Only local Dockerfile builds are supported")
            context = confined(source, str(base / build.get("context", ".")))
            dockerfile = confined(context, build.get("dockerfile", "Dockerfile"))
            item["build"] = {"context": str(context), "dockerfile": str(dockerfile)}
            if "args" in build:
                item["build"]["args"] = scalar_environment(build["args"])
            if "target" in build:
                if not re.fullmatch(r"[A-Za-z0-9_-]+", str(build["target"])):
                    raise ValueError("Invalid build target")
                item["build"]["target"] = build["target"]
            # Repository image names must never overwrite an operator's existing image tag.
            item["image"] = prefix + "-" + key + ":" + request["operation"]
        if not item.get("image"):
            raise ValueError("Every service needs an image or local build")
        if "depends_on" in service:
            depends = service["depends_on"]
            if isinstance(depends, list):
                depends = {d: {"condition": "service_started"} for d in depends}
            if not isinstance(depends, dict):
                raise ValueError("Invalid dependencies")
            for dependency, options in depends.items():
                if dependency not in services or not isinstance(options, dict) or set(options) - {"condition", "restart", "required"}:
                    raise ValueError("Invalid dependencies")
                if options.get("condition", "service_started") not in {"service_started", "service_healthy"}:
                    raise ValueError("One-shot dependencies are not supported")
            item["depends_on"] = depends
        if "healthcheck" in service:
            health = service["healthcheck"]
            if not isinstance(health, dict) or set(health) - {"test", "interval", "timeout", "retries", "start_period", "start_interval", "disable"}:
                raise ValueError("Invalid health check")
            item["healthcheck"] = health
        mounts = []
        for mount in service.get("volumes", []):
            if not isinstance(mount, str):
                raise ValueError("Use source:target volume notation")
            fields = mount.split(":")
            if len(fields) not in (2, 3) or (len(fields) == 3 and fields[2] not in {"ro", "rw"}):
                raise ValueError("Anonymous mounts and mount options are unavailable")
            origin, target = fields[:2]
            if not target.startswith("/") or ".." in target.split("/") or target.startswith(("/proc", "/sys", "/dev")) or target in {"/", "/var/run", "/run"} or "docker.sock" in target:
                raise ValueError("Invalid mount target")
            if origin.startswith("."):
                host = confined(source, str(base / origin))
                readonly = True
            else:
                if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}", origin):
                    raise ValueError("Host paths are not allowed")
                host = site_root / "data" / origin
                host.mkdir(parents=True, exist_ok=True)
                if host.is_symlink():
                    raise ValueError("Data directories cannot be symlinks")
                readonly = fields[-1] == "ro"
            mounts.append({"type": "bind", "source": str(host), "target": target, "read_only": readonly})
        if mounts:
            item["volumes"] = mounts
        result["services"][key] = item
        roles[key] = role
    selected = request["configuration"]["service"]
    if selected not in services:
        raise ValueError("HTTP service was not found in Compose")
    return result, roles


def main(request):
    if os.environ.get("SYSCRAFT_CONTAINER") != "1":
        raise RuntimeError("The deployment controller must run inside a container")
    site = str(uuid.UUID(request["id"]))
    operation = str(uuid.UUID(request["operation"]))
    storage_root = Path(os.environ.get("SYSCRAFT_VOLUME_ROOT", "/var/lib/syscraft"))
    site_root = storage_root / ("github-" + site)
    private = storage_root / "agent" / "github" / site
    if site_root.is_symlink() or private.is_symlink():
        raise ValueError("Deployment roots cannot be symlinks")
    site_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(site_root, 0o700)
    private.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(private, 0o700)
    state_path = private / "state.json"
    config_path = private / "compose.json"
    project = "syscraft-github-" + site.replace("-", "")
    state = json.loads(state_path.read_text()) if state_path.exists() else {"resources": [], "roles": {}, "commit": "", "services": []}
    previous_config = config_path.read_bytes() if config_path.exists() else None
    previous_state = json.loads(json.dumps(state))
    runtime_changed = False
    known = {r["id"]: r for r in state["resources"]}
    for owned in request.get("known", []):
        if owned["docker_id"] not in known:
            raise ValueError("The deployment ownership journal does not match")
    verify_resources(site, state["resources"])
    steps = []
    compose = ["docker", "compose", "--project-name", project, "--file", str(config_path)]

    def capture():
        resources = []
        for service, role in state["roles"].items():
            name = "syscraft-" + site.replace("-", "") + ("-wordpress" if role == "wordpress" else "-" + service)
            try:
                value = inspect("container", name)
                actual = value["Config"]["Labels"]
                if all(actual.get(k) == v for k, v in labels(site, role).items()):
                    resources.append({"role": role, "kind": "container", "id": value["Id"]})
            except RuntimeError:
                pass
        try:
            value = inspect("network", "syscraft-" + site.replace("-", "") + "-network")
            if all(value.get("Labels", {}).get(k) == v for k, v in labels(site, "network").items()):
                resources.append({"role": "network", "kind": "network", "id": value["Id"]})
        except RuntimeError:
            pass
        state["resources"] = resources
        state_path.write_text(json.dumps(state))
        os.chmod(state_path, 0o600)
        return resources

    build_name = "syscraft-build-" + operation
    try:
        command = request["command"]
        if command in {"deploy", "configure"}:
            config = request["configuration"]
            source = site_root / "releases" / operation
            source.parent.mkdir(parents=True, exist_ok=True)
            if source.exists():
                raise ValueError("Deployment source already exists; use a fresh operation")
            credential = base64.b64encode(("x-access-token:" + request["token"]).encode()).decode()
            env = {"GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_COUNT": "2",
                   "GIT_CONFIG_KEY_0": "http.https://github.com/.extraHeader", "GIT_CONFIG_VALUE_0": "Authorization: Basic " + credential,
                   "GIT_CONFIG_KEY_1": "core.hooksPath", "GIT_CONFIG_VALUE_1": "/dev/null"}
            if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", config["repository"]):
                raise ValueError("Invalid repository")
            run(["git", "clone", "--depth", "1", "--single-branch", "--branch", config["branch"],
                 "--", "https://github.com/" + config["repository"] + ".git", str(source)], env=env, timeout=60)
            commit = run(["git", "-C", str(source), "rev-parse", "HEAD"]).strip()
            shutil.rmtree(source / ".git")
            root = confined(source, config["root"])
            steps.append("repository_checkout")
            if request["runtime_type"] == "github-static":
                run(["docker", "run", "--rm", "--name", build_name, "--memory", str(request["memory"]) + "m",
                     "--cpus", str(request["cpu"]), "--pids-limit", "256", "--cap-drop", "ALL",
                     "--security-opt", "no-new-privileges:true", "--mount", f"type=bind,source={source},target=/source",
                     "--workdir", "/source/" + config["root"], config["build_image"], "sh", "-ec", config["build_command"]], timeout=360)
                output = confined(root, config["output"])
                if not output.is_dir() or not (output / "index.html").is_file() or any(p.is_symlink() for p in output.rglob("*")):
                    raise ValueError("Static output must contain index.html and no symlinks")
                generated = {"services": {}, "networks": {"site": {"name": "syscraft-" + site.replace("-", "") + "-network", "labels": labels(site, "network")}, "edge": {"external": True, "name": request["edge_network"]}}}
                mounts = [{"type": "bind", "source": str(output), "target": "/usr/share/nginx/html", "read_only": True}]
                nginx = "server { listen 80; root /usr/share/nginx/html; location ~ /\\.(?!well-known/) { deny all; } location / { try_files $uri $uri/ /index.html; } }"
                roles = {}
            else:
                compose_file = confined(root, config["compose_file"])
                raw = yaml.safe_load(compose_file.read_text())
                generated, roles = managed_compose(raw, root, site_root, request, compose_file.parent)
                mounts = []
                nginx = "server { listen 80; resolver 127.0.0.11 valid=10s; location / { set $backend " + config["service"] + ":" + str(config["port"]) + "; proxy_pass http://$backend; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection upgrade; } }"
            # Put the gateway config outside every repository/application bind mount.
            gateway_file = private / ("nginx-" + operation + ".conf")
            gateway_file.write_text(nginx)
            mounts.append({"type": "bind", "source": str(gateway_file), "target": "/etc/nginx/conf.d/default.conf", "read_only": True})
            generated["services"]["syscraft-gateway"] = {
                "image": "nginx:1.28-alpine", "container_name": "syscraft-" + site.replace("-", "") + "-wordpress",
                "labels": labels(site, "wordpress"), "networks": ["site", "edge"], "volumes": mounts,
                "restart": request["restart"], "mem_limit": "128m", "cpus": 0.5, "pids_limit": 128,
                "security_opt": ["no-new-privileges:true"]}
            roles["syscraft-gateway"] = "wordpress"
            for key, role in roles.items():
                name = generated["services"][key]["container_name"]
                existing = run(["docker", "ps", "-aq", "--filter", "name=^/" + name + "$"]).strip()
                if existing and not any(r["id"].startswith(existing) for r in state["resources"]):
                    raise ValueError("Existing container is not owned by this deployment")
            network_name = generated["networks"]["site"]["name"]
            existing = run(["docker", "network", "ls", "-q", "--filter", "name=^" + network_name + "$"]).strip()
            if existing and not any(r["kind"] == "network" and r["id"].startswith(existing) for r in state["resources"]):
                raise ValueError("Existing network is not owned by this deployment")
            # Escape literal dollars: Compose must not interpolate controller environment variables.
            config_path.write_text(json.dumps(generated).replace("$", "$$"))
            os.chmod(config_path, 0o600)
            state.update({"roles": {**state["roles"], **roles}, "commit": commit, "services": list(roles)})
            steps.append("build_configuration")
            run(compose + ["build"], timeout=240)
            run(compose + ["pull", "--ignore-buildable"], timeout=120)
            for service in generated["services"].values():
                image = inspect("image", service["image"])
                targets = {v["target"] for v in service.get("volumes", [])}
                if set(image.get("Config", {}).get("Volumes") or {}) - targets:
                    raise ValueError("Image data directories require explicit persistent mounts")
            steps.append("container_build")
            runtime_changed = True
            run(compose + ["up", "--detach", "--remove-orphans", "--wait", "--wait-timeout", "60"], timeout=120)
            state["roles"] = roles
            steps.append("application_runtime")
        elif command in {"start", "stop", "restart"}:
            if not config_path.exists():
                raise ValueError("Deploy the repository first")
            run(compose + [command], timeout=90)
            steps.append("runtime_" + command)
        elif command == "delete":
            if config_path.exists():
                run(compose + ["down", "--remove-orphans"], timeout=90)
            if request["purge"]:
                shutil.rmtree(site_root)
            state["roles"] = {}
            steps.append("application_removed")
        else:
            raise ValueError("Unknown operation")
        return {**state, "resources": capture(), "steps": steps, "ok": True}
    except Exception:
        if not runtime_changed:
            state = previous_state
            if previous_config is not None:
                config_path.write_bytes(previous_config)
            elif config_path.exists():
                config_path.unlink()
        return {**state, "resources": capture(), "steps": steps, "ok": False}
    finally:
        # A timed-out build must not keep running independently of its operation.
        try:
            run(["docker", "rm", "--force", build_name], timeout=20)
        except Exception:
            pass


if __name__ == "__main__":
    try:
        def expired(_signum, _frame):
            raise TimeoutError("Deployment time limit exceeded")
        signal.signal(signal.SIGALRM, expired)
        signal.alarm(470)
        result = main(json.load(sys.stdin))
        print(json.dumps(result))
        sys.exit(0 if result["ok"] else 1)
    except Exception:
        print(json.dumps({"resources": [], "steps": [], "ok": False}))
        sys.exit(1)
