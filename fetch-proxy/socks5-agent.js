import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {once} from 'node:events';

const SOCKS5_ERRORS = [
	'', 'general SOCKS server failure', 'connection not allowed by ruleset',
	'Network unreachable', 'Host unreachable', 'Connection refused',
	'TTL expired', 'Command not supported', 'Address type not supported',
];

// SOCKS5 uses a single byte for string lengths.
function prefixed(value, encoding = 'utf8') {
	const bytes = Buffer.from(value, encoding);
	return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

function address(host) {
	switch (net.isIP(host)) {
		case 4:
			return Buffer.from([1, ...host.split('.').map(Number)]);
		case 6: {
			// URL normalizes embedded IPv4 into hexadecimal groups.
			const ip = new URL(`http://[${host.split('%')[0]}]/`).hostname.slice(1, -1);
			const [left, right] = ip.split('::');
			const head = left ? left.split(':') : [];
			const tail = right ? right.split(':') : [];
			const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
			const bytes = Buffer.alloc(17);
			bytes[0] = 4;
			groups.forEach((group, i) => bytes.writeUInt16BE(parseInt(group, 16), 1 + i * 2));
			return bytes;
		}
		default:
			return Buffer.concat([Buffer.from([3]), prefixed(host, 'ascii')]);
	}
}

async function handshake(socket, { host, port }, { username, password }) {
	// Replies may span packets, or share a packet with the first application bytes.
	const chunks = socket.iterator({ destroyOnReturn: false });
	let pending = Buffer.alloc(0);
	async function read(size) {
		while (pending.length < size) {
			const { value, done } = await chunks.next();
			if (done) throw new Error('SOCKS5: connection closed during handshake');
			pending = Buffer.concat([pending, value]);
		}
		const result = pending.subarray(0, size);
		pending = pending.subarray(size);
		return result;
	}

	try {
		socket.write(Buffer.from(username == null ? [5, 1, 0] : [5, 2, 0, 2]));
		const [version, method] = await read(2);
		if (version !== 5) throw new Error(`SOCKS5: unexpected version ${version}`);
		if (method === 255) throw new Error('SOCKS5: no acceptable authentication method');
		if (method === 2 && username != null) {
			socket.write(Buffer.concat([Buffer.from([1]), prefixed(username), prefixed(password ?? '')]));
			const [authVersion, status] = await read(2);
			if (authVersion !== 1) throw new Error('SOCKS5: unexpected auth reply version');
			if (status !== 0) throw new Error('SOCKS5: authentication failed');
		} else if (method !== 0) {
			throw new Error(`SOCKS5: unsupported auth method ${method}`);
		}

		const portBytes = Buffer.from([port >> 8, port & 255]);
		socket.write(Buffer.concat([Buffer.from([5, 1, 0]), address(host), portBytes]));
		const [, reply, , type] = await read(4);
		if (reply) throw new Error(`SOCKS5: ${SOCKS5_ERRORS[reply] ?? `error ${reply}`}`);

		// Consume bound address and port before handing the socket to HTTP.
		let length;
		switch (type) {
			case 1: length = 4; break;
			case 4: length = 16; break;
			case 3: [length] = await read(1); break;
			default: throw new Error(`SOCKS5: unknown address type ${type}`);
		}
		await read(length + 2);
	} finally {
		await chunks.return();
	}
	if (pending.length) socket.unshift(pending);
}

async function connect(proxy, target, secure) {
	let socket = net.createConnection({ host: proxy.proxyHost, port: proxy.proxyPort });
	try {
		await handshake(socket, target, proxy);
		if (secure) {
			socket = tls.connect({ socket, servername: target.servername ?? target.host });
			await once(socket, 'secureConnect');
		}
		return socket;
	} catch (error) {
		socket.destroy();
		throw error;
	}
}

/** Pass the returned URL selector as the fetch-hook agent option. */
export function createSocks5Agent(proxyUrl, agentOptions) {
	const url = new URL(proxyUrl);
	const { proxyHost, proxyPort, username, password, ...options } = {
		proxyHost: url.hostname.replace(/^\[|\]$/g, ''),
		proxyPort: Number(url.port) || 1080,
		username: url.username ? decodeURIComponent(url.username) : null,
		password: url.password ? decodeURIComponent(url.password) : null,
		...agentOptions,
	};
	const proxy = { proxyHost: proxyHost ?? '127.0.0.1', proxyPort: proxyPort ?? 1080, username, password };
	const agents = new Map();

	return target => {
		const transport = target.protocol === 'https:' ? https : http;
		if (!agents.has(transport)) {
			const agent = new transport.Agent(options);
			agent.createConnection = (request, callback) => {
				connect(proxy, request, transport === https).then(socket => callback(null, socket), callback);
				return null;
			};
			agents.set(transport, agent);
		}
		return agents.get(transport);
	};
}
