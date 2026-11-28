"""Real Docker lifecycle tests. Run only beside a disposable Docker-in-Docker engine.

GitHub checkout is replaced with a local fixture; builds, mounts, Compose, HTTP
routing and lifecycle commands use the real isolated engine.
"""
import copy
import json
import os
from pathlib import Path
import unittest
import uuid
from unittest.mock import patch

import runner


@unittest.skipUnless(os.environ.get("SYSCRAFT_GITHUB_TEST") == "disposable-engine", "Requires a disposable engine")
class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.site = str(uuid.uuid4())
        self.request = {"id": self.site, "operation": str(uuid.uuid4()), "command": "deploy", "configuration": {
            "repository": "fixture/site", "branch": "main", "root": ".", "build_image": "alpine:3.23",
            "build_command": "mkdir -p dist && cp index.html dist/", "output": "dist", "compose_file": "compose.yaml", "service": "web", "port": 80},
            "runtime_type": "github-static", "token": "ephemeral-fixture-token", "purge": False,
            "memory": 256, "cpu": 1, "restart": "unless-stopped", "edge_network": "syscraft-github-fixture-edge", "known": []}
        self.real_run = runner.run

    def fixture_run(self, argv, **kwargs):
        if argv[:2] == ["git", "clone"]:
            destination = Path(argv[-1])
            destination.mkdir(parents=True)
            (destination / ".git").mkdir()
            (destination / "index.html").write_text("<h1>GitHub deployment fixture</h1>")
            (destination / "Dockerfile").write_text("FROM nginx:1.28-alpine\nCOPY index.html /usr/share/nginx/html/index.html\n")
            (destination / "compose.yaml").write_text("services:\n  web:\n    build: .\n    volumes:\n      - appdata:/data\nvolumes:\n  appdata:\n")
            # The token is available for checkout, never in the repository or build command.
            self.assertIn("Authorization: Basic", kwargs["env"]["GIT_CONFIG_VALUE_0"])
            return ""
        if argv[:1] == ["git"]:
            return "a" * 40 + "\n"
        if argv[:3] == ["docker", "run", "--rm"]:
            self.assertNotIn(self.request["token"], " ".join(argv))
            self.assertNotIn("docker.sock", " ".join(argv))
        return self.real_run(argv, **kwargs)

    def execute(self, request=None):
        with patch.object(runner, "run", side_effect=self.fixture_run):
            result = runner.main(request or self.request)
        self.assertTrue(result["ok"], result)
        return result

    def gateway(self):
        return "syscraft-" + self.site.replace("-", "") + "-wordpress"

    def test_static_build_failed_redeploy_and_lifecycle(self):
        result = self.execute()
        self.assertIn("GitHub deployment fixture", self.real_run(["docker", "exec", self.gateway(), "wget", "-qO-", "http://127.0.0.1/"]))
        self.assertEqual(result["commit"], "a" * 40)
        failed = copy.deepcopy(self.request)
        failed["operation"] = str(uuid.uuid4())
        failed["configuration"]["build_command"] = "exit 1"
        with patch.object(runner, "run", side_effect=self.fixture_run):
            failed_result = runner.main(failed)
        self.assertFalse(failed_result["ok"])
        self.assertEqual(result["resources"], failed_result["resources"])
        self.assertIn("GitHub deployment fixture", self.real_run(["docker", "exec", self.gateway(), "wget", "-qO-", "http://127.0.0.1/"]))
        for command, running in [("stop", False), ("start", True), ("restart", True)]:
            self.request["command"] = command
            self.execute()
            self.assertEqual(runner.inspect("container", self.gateway())["State"]["Running"], running)
        self.request.update(command="delete", purge=True)
        self.assertEqual(self.execute()["resources"], [])
        self.assertFalse((Path("/var/lib/syscraft") / ("github-" + self.site)).exists())

    def test_compose_build_persistent_mounts_and_gateway(self):
        self.request["runtime_type"] = "github-compose"
        result = self.execute()
        self.assertEqual(len(result["resources"]), 3)  # service, gateway, site network
        response = self.real_run(["docker", "exec", self.gateway(), "wget", "-qO-", "http://127.0.0.1/"])
        self.assertIn("GitHub deployment fixture", response)
        app = runner.inspect("container", "syscraft-" + self.site.replace("-", "") + "-web")
        self.assertFalse(app["HostConfig"]["Privileged"])
        self.assertFalse(app["HostConfig"]["PortBindings"])
        self.assertTrue(any(m["Source"].startswith("/var/lib/syscraft/github-" + self.site + "/data/") for m in app["Mounts"]))
        self.request.update(command="delete", purge=False)
        self.execute()
        self.assertTrue((Path("/var/lib/syscraft") / ("github-" + self.site) / "data/appdata").exists())


if __name__ == "__main__":
    if not runner.run(["docker", "network", "ls", "-q", "--filter", "name=^syscraft-github-fixture-edge$"]).strip():
        runner.run(["docker", "network", "create", "syscraft-github-fixture-edge"])
    unittest.main()
