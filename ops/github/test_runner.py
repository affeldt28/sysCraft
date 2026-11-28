import copy
from pathlib import Path
import tempfile
import unittest

from runner import component, confined, managed_compose, scalar_environment


class ComposePolicyTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.request = {"id": "3a3f5991-a4aa-4424-b6df-2a51f3a72b33", "operation": "c8f60c7e-af2d-4b2b-a5ed-377b4d27e6c9", "edge_network": "controlled-edge", "memory": 512, "cpu": 1, "restart": "unless-stopped", "configuration": {"service": "web"}}
        self.raw = {"services": {"web": {"image": "nginx:1.28-alpine", "volumes": ["content:/data"], "ports": ["1234:80"]}}}

    def convert(self, raw=None):
        return managed_compose(raw or self.raw, self.source, self.root / "site", self.request)

    def test_replaces_host_ports_names_networks_and_storage(self):
        value, roles = self.convert()
        web = value["services"]["web"]
        self.assertNotIn("ports", web)
        self.assertEqual(web["networks"], ["site"])
        self.assertEqual(web["labels"]["io.syscraft.resource-id"], component(self.request["id"], roles["web"]))
        self.assertTrue(web["volumes"][0]["source"].startswith(str(self.root / "site/data")))
        self.assertEqual(web["mem_limit"], "512m")

    def test_rejects_docker_socket_privileges_hooks_and_host_namespaces(self):
        for key, value in [("privileged", True), ("network_mode", "host"), ("pid", "host"), ("devices", ["/dev/sda"]), ("post_start", [{"command": "id"}]), ("env_file", "/etc/passwd"), ("volumes_from", ["other"])]:
            raw = copy.deepcopy(self.raw)
            raw["services"]["web"][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.convert(raw)
        for mount in ["/var/run/docker.sock:/var/run/docker.sock", "../../host:/data", "anonymous", "content:/proc", "content:/"]:
            raw = copy.deepcopy(self.raw)
            raw["services"]["web"]["volumes"] = [mount]
            with self.subTest(mount=mount), self.assertRaises(ValueError):
                self.convert(raw)

    def test_rejects_remote_build_contexts_and_secret_forwarding(self):
        for build in [{"context": "https://github.com/a/b"}, {"context": ".."}, {"context": ".", "ssh": ["default"]}]:
            raw = {"services": {"web": {"build": build}}}
            with self.assertRaises(ValueError):
                self.convert(raw)
        with self.assertRaises(ValueError):
            scalar_environment({"TOKEN": "${BETTER_AUTH_SECRET}"})

    def test_rejects_external_resources_and_path_symlinks(self):
        for key, value in [("volumes", {"content": {"external": True}}), ("networks", {"default": {"external": True}}), ("include", ["/etc/compose.yaml"])]:
            raw = copy.deepcopy(self.raw)
            raw[key] = value
            with self.assertRaises(ValueError):
                self.convert(raw)
        (self.source / "escape").symlink_to(self.root)
        with self.assertRaises(ValueError):
            confined(self.source, "escape")

    def test_repository_bind_mounts_are_read_only(self):
        (self.source / "config").mkdir()
        raw = copy.deepcopy(self.raw)
        raw["services"]["web"]["volumes"] = ["./config:/app/config:rw"]
        value, _ = self.convert(raw)
        self.assertTrue(value["services"]["web"]["volumes"][0]["read_only"])

    def test_nested_compose_paths_resolve_relative_to_the_file(self):
        nested = self.source / "docker"
        nested.mkdir()
        (self.source / "Dockerfile").write_text("FROM nginx:1.28-alpine\n")
        (nested / "config").mkdir()
        raw = {"services": {"web": {"build": {"context": ".."}, "volumes": ["./config:/config"]}}}
        value, _ = managed_compose(raw, self.source, self.root / "site", self.request, nested)
        self.assertEqual(value["services"]["web"]["build"]["context"], str(self.source))
        self.assertEqual(value["services"]["web"]["volumes"][0]["source"], str(nested / "config"))


if __name__ == "__main__":
    unittest.main()
