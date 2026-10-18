import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
/** In-memory Engine API simulator. Never opens or forwards to a real Docker socket. */
export function mutationFixture() {
	const controls = { pauseStart: false, failStart: false };
	const images = new Map<
		string,
		{ Id: string; RepoTags: string[]; RepoDigests: string[]; Size: number; Created: number }
	>();
	const containers = new Map<
		string,
		{
			Id: string;
			Name: string;
			Config: Record<string, unknown>;
			HostConfig: Record<string, unknown>;
			State: { Running: boolean; Status: string; StartedAt: string };
			NetworkSettings: { Networks: Record<string, unknown> };
			Mounts: unknown[];
		}
	>();
	const volumes = new Map<
		string,
		{
			Name: string;
			Driver: string;
			Labels: Record<string, string>;
			Mountpoint: string;
			CreatedAt: string;
		}
	>();
	const networks = new Map<
		string,
		{
			Id: string;
			Name: string;
			Driver: string;
			Labels: Record<string, string>;
			Containers: Record<string, unknown>;
			IPAM: { Config: { Subnet: string }[] };
		}
	>();
	const id = () => randomBytes(32).toString('hex');
	const external = id();
	containers.set(external, {
		Id: external,
		Name: '/integration-container',
		Config: { Image: 'external:1', Labels: {}, Env: ['TEST_SECRET=hidden-test-value'] },
		HostConfig: {},
		State: { Running: true, Status: 'running', StartedAt: new Date().toISOString() },
		NetworkSettings: { Networks: {} },
		Mounts: [],
	});
	const server = createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', 'http://fixture'),
			path = url.pathname.replace(/^\/v[\d.]+/, ''),
			method = req.method;
		const send = (value: unknown, status = 200) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(value));
		};
		let body: Record<string, unknown> = {};
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(Buffer.from(chunk));
		if (chunks.length) {
			try {
				body = JSON.parse(Buffer.concat(chunks).toString());
			} catch {
				send({ message: 'bad request' }, 400);
				return;
			}
		}
		if (method === 'GET' && path === '/containers/json') {
			send(
				[...containers.values()].map((c) => ({
					Id: c.Id,
					Names: [c.Name],
					Image: c.Config.Image,
					ImageID: c.Config.Image,
					State: c.State.Status,
					Status: c.State.Running ? 'Up' : 'Exited',
					Created: 1700000000,
					Ports: [],
					Labels: c.Config.Labels,
					Mounts: c.Mounts,
					NetworkSettings: c.NetworkSettings,
				})),
			);
			return;
		}
		if (method === 'GET' && path === '/images/json') {
			send(
				[...new Set(images.values())].map((image) => ({
					...image,
					ParentId: '',
					SharedSize: -1,
					Labels: {},
					Containers: 0,
				})),
			);
			return;
		}
		if (method === 'GET' && path === '/volumes') {
			send({ Volumes: [...volumes.values()], Warnings: [] });
			return;
		}
		if (method === 'GET' && path === '/networks') {
			send([...networks.values()]);
			return;
		}
		if (method === 'POST' && path === '/images/create') {
			const ref = url.searchParams.get('fromImage')!;
			if (ref.startsWith('fail')) {
				send({ message: 'pull failed' }, 500);
				return;
			}
			const key = `sha256:${id()}`,
				image = {
					Id: key,
					RepoTags: [ref],
					RepoDigests: [`${ref.split(':')[0]}@${key}`],
					Size: 1024,
					Created: 1700000000,
				};
			images.set(ref, image);
			images.set(key, image);
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(`${JSON.stringify({ status: 'Downloaded' })}\n`);
			return;
		}
		const imageMatch = path.match(/^\/images\/(.+)\/json$/);
		if (method === 'GET' && imageMatch) {
			const image = images.get(decodeURIComponent(imageMatch[1]!));
			send(
				image ? { ...image, Created: new Date().toISOString() } : { message: 'not found' },
				image ? 200 : 404,
			);
			return;
		}
		if (method === 'DELETE' && path.startsWith('/images/')) {
			const image = images.get(decodeURIComponent(path.slice(8)));
			if (image)
				for (const [key, value] of images) if (value.Id === image.Id) images.delete(key);
			send([]);
			return;
		}
		if (method === 'POST' && path === '/containers/create') {
			const name = url.searchParams.get('name')!;
			if ([...containers.values()].some((c) => c.Name === `/${name}`)) {
				send({ message: 'conflict' }, 409);
				return;
			}
			const key = id(),
				host = body.HostConfig as Record<string, unknown>;
			const mounts = (host.Mounts ?? []) as Record<string, unknown>[];
			containers.set(key, {
				Id: key,
				Name: `/${name}`,
				Config: body,
				HostConfig: host,
				State: { Running: false, Status: 'created', StartedAt: new Date().toISOString() },
				NetworkSettings: {
					Networks: ((body.NetworkingConfig as Record<string, unknown>)
						?.EndpointsConfig ?? {}) as Record<string, unknown>,
				},
				Mounts: mounts.map((m) => ({
					...m,
					Name: m.Source,
					Destination: m.Target,
					RW: !m.ReadOnly,
				})),
			});
			send({ Id: key, Warnings: [] }, 201);
			return;
		}
		const cm = path.match(/^\/containers\/([a-f0-9]+)(?:\/(.+))?$/);
		if (cm) {
			const c = containers.get(cm[1]!);
			if (!c) {
				send({ message: 'not found' }, 404);
				return;
			}
			if (method === 'GET' && cm[2] === 'json') {
				send(c);
				return;
			}
			if (method === 'POST' && ['start', 'stop', 'restart'].includes(cm[2]!)) {
				if (controls.failStart && cm[2] === 'start') {
					send({ message: 'isolated startup failure' }, 500);
					return;
				}
				c.State.Running = cm[2] !== 'stop';
				c.State.Status = c.State.Running ? 'running' : 'exited';
				if (controls.pauseStart && cm[2] === 'start') return;
				send({}, 204);
				return;
			}
			if (method === 'POST' && cm[2] === 'update') {
				Object.assign(c.HostConfig, body);
				send({ Warnings: [] });
				return;
			}
			if (method === 'DELETE') {
				containers.delete(c.Id);
				send({}, 204);
				return;
			}
			if (method === 'GET' && cm[2] === 'stats') {
				send({ read: new Date().toISOString() });
				return;
			}
			if (method === 'GET' && cm[2] === 'logs') {
				const message = Buffer.from(
						`${new Date().toISOString()} Isolated integration fixture is ready.\n`,
					),
					header = Buffer.alloc(8);
				header[0] = 1;
				header.writeUInt32BE(message.length, 4);
				res.writeHead(200, { 'content-type': 'application/vnd.docker.raw-stream' });
				res.end(Buffer.concat([header, message]));
				return;
			}
		}
		if (method === 'POST' && path === '/volumes/create') {
			const name = String(body.Name);
			if (volumes.has(name)) {
				send({ message: 'conflict' }, 409);
				return;
			}
			const value = {
				Name: name,
				Driver: 'local',
				Options: {},
				Scope: 'local',
				Labels: body.Labels as Record<string, string>,
				Mountpoint: `/fixture/${name}`,
				CreatedAt: new Date().toISOString(),
			};
			volumes.set(name, value);
			send(value, 201);
			return;
		}
		if (path.startsWith('/volumes/')) {
			const name = path.slice(9),
				volume = volumes.get(name);
			if (!volume) {
				send({ message: 'not found' }, 404);
				return;
			}
			if (method === 'DELETE') {
				volumes.delete(name);
				send({}, 204);
			} else send(volume);
			return;
		}
		if (method === 'POST' && path === '/networks/create') {
			const key = id(),
				value = {
					Id: key,
					Name: String(body.Name),
					Driver: 'bridge',
					Labels: body.Labels as Record<string, string>,
					Containers: {},
					IPAM: { Config: [{ Subnet: '172.28.0.0/16' }] },
				};
			networks.set(key, value);
			send({ Id: key, Warning: '' }, 201);
			return;
		}
		const nm = path.match(/^\/networks\/([^/]+)(?:\/(connect|disconnect))?$/);
		if (nm) {
			const net = networks.get(nm[1]!);
			if (!net) {
				send({ message: 'not found' }, 404);
				return;
			}
			if (method === 'DELETE') {
				networks.delete(net.Id);
				send({}, 204);
			} else if (method === 'POST') {
				const key = String(body.Container);
				if (nm[2] === 'connect') {
					net.Containers[key] = { Name: key };
					const target = containers.get(key);
					if (target) target.NetworkSettings.Networks[net.Name] = { NetworkID: net.Id };
				} else {
					delete net.Containers[key];
					const target = containers.get(key);
					if (target) delete target.NetworkSettings.Networks[net.Name];
				}
				send({});
			} else send(net);
			return;
		}
		send({ message: 'fixture route not found' }, 404);
	});
	return { server, containers, volumes, networks, images, external, controls };
}
