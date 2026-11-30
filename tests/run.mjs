/**
 * The package's test suite.
 *
 * It runs against the **compiled** node and credential — the same files n8n
 * loads — with a hand-built IExecuteFunctions stub and a local HTTP server that
 * answers the way `api-v1` does. No n8n install, no network, no account.
 *
 *   npm test        # builds, then runs this file
 *   node tests/run.mjs
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

const { Pinin } = require('../dist/nodes/Pinin/Pinin.node.js');
const { PininApi } = require('../dist/credentials/PininApi.credentials.js');

const API_KEY = 'pnn_live_test_9f3a1c0b7d2e4f6a';
const CREDENTIAL_TYPE = 'pininApi';

// ---------------------------------------------------------------------------
// Stub server — answers like api-v1
// ---------------------------------------------------------------------------

/** Every request the node made, in order. */
const seen = [];

let jobCounter = 0;

function json(res, status, payload, headers = {}) {
	res.writeHead(status, { 'content-type': 'application/json', ...headers });
	res.end(JSON.stringify(payload));
}

function apiError(res, status, code, message, extra = {}) {
	json(res, status, {
		error: { type: 'api_error', code, message, request_id: 'req_stub_0001', ...extra },
	});
}

const server = http.createServer((req, res) => {
	let raw = '';
	req.on('data', (chunk) => {
		raw += chunk;
	});
	req.on('end', () => {
		const url = new URL(req.url, 'http://127.0.0.1');
		const path = url.pathname.replace(/^\/api\/v1/, '');
		let body;
		try {
			body = raw ? JSON.parse(raw) : undefined;
		} catch {
			body = raw;
		}

		seen.push({
			method: req.method,
			path,
			query: Object.fromEntries(url.searchParams),
			headers: req.headers,
			body,
		});

		if (req.method === 'GET' && path === '/account') {
			return json(res, 200, {
				object: 'account',
				plan: { tier: 'enterprise', status: 'active', credits: 998 },
				limits: { batch_cap: 500, concurrency: 24, requests_per_minute: 120 },
			});
		}

		if (req.method === 'GET' && path === '/usage') {
			return json(res, 200, {
				object: 'usage',
				days: Number(url.searchParams.get('days') ?? 30),
				totals: { requests: 412, errors: 3, restorations: 120, credits: 120 },
			});
		}

		if (req.method === 'POST' && path === '/restorations') {
			if (String(body?.image_url ?? '').includes('no-credits')) {
				return apiError(
					res,
					402,
					'insufficient_credits',
					'Your credit balance cannot cover this request. Top up to continue.',
				);
			}

			jobCounter += 1;
			return json(
				res,
				201,
				{
					object: 'restoration',
					id: `job-${jobCounter}`,
					status: 'pending',
					mode: body?.mode ?? 'all-in-one',
					credits: 0,
					metadata: body?.metadata ?? null,
					images: { original: { url: 'https://images.pinin.ai/original.jpg', expires_in: 3600 }, restored: null },
				},
				{ 'retry-after': '2' },
			);
		}

		if (req.method === 'GET' && path === '/restorations') {
			return json(res, 200, {
				object: 'list',
				data: [
					{ object: 'restoration', id: 'job-1', status: 'completed' },
					{ object: 'restoration', id: 'job-2', status: 'completed' },
				],
				has_more: false,
				next_cursor: null,
				next_cursor_id: null,
			});
		}

		const download = path.match(/^\/restorations\/([^/]+)\/download$/);
		if (req.method === 'GET' && download) {
			res.writeHead(302, {
				location: `${origin}/signed/${download[1]}-${url.searchParams.get('image') ?? 'restored'}.jpg?exp=1&sig=stub`,
			});
			return res.end();
		}

		if (req.method === 'GET' && path.startsWith('/signed/')) {
			res.writeHead(200, { 'content-type': 'image/jpeg' });
			return res.end('IMAGE BYTES');
		}

		const cancel = path.match(/^\/restorations\/([^/]+)\/cancel$/);
		if (req.method === 'POST' && cancel) {
			return json(res, 200, {
				object: 'restoration',
				id: cancel[1],
				status: 'failed',
				error: { code: 'cancelled', message: 'Cancelled by the customer.' },
			});
		}

		const one = path.match(/^\/restorations\/([^/]+)$/);
		if (req.method === 'GET' && one) {
			return json(res, 200, {
				object: 'restoration',
				id: one[1],
				status: 'completed',
				mode: 'all-in-one',
				credits: 1,
				images: {
					original: { url: 'https://images.pinin.ai/original.jpg', expires_in: 3600 },
					restored: { url: 'https://images.pinin.ai/restored.jpg', expires_in: 3600 },
				},
			});
		}

		return apiError(res, 404, 'unknown_route', `No route for ${req.method} ${path}`);
	});
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
const baseUrl = `${origin}/api/v1`;

const credential = new PininApi();

// ---------------------------------------------------------------------------
// n8n harness: IExecuteFunctions stub
// ---------------------------------------------------------------------------

/**
 * Resolve a credential's `authenticate` block the way n8n does, so the header
 * that reaches the server proves the credential definition is what sends it.
 */
function authenticatedHeaders(credentialType, values, baseHeaders = {}) {
	const definition = credentialType === CREDENTIAL_TYPE ? credential : null;
	if (!definition) throw new Error(`Unknown credential type ${credentialType}`);

	const headers = { ...baseHeaders };
	const template = definition.authenticate.properties.headers ?? {};

	for (const [name, raw] of Object.entries(template)) {
		const value = raw.startsWith('=') ? raw.slice(1) : raw;
		headers[name] = value.replace(
			/\{\{\s*(?:\$credentials\.)?([A-Za-z0-9_]+)\s*\}\}/g,
			(_match, key) => String(values[key] ?? ''),
		);
	}

	return headers;
}

function withQuery(url, qs) {
	if (!qs) return url;
	const parsed = new URL(url);
	for (const [key, value] of Object.entries(qs)) {
		if (value !== undefined && value !== null) parsed.searchParams.set(key, String(value));
	}
	return parsed.toString();
}

async function requestOnce(credentialType, options, values) {
	const url = withQuery(options.url, options.qs);
	const headers = authenticatedHeaders(credentialType, values, options.headers ?? {});

	// 2.x transports read `disableFollowRedirect`, 1.x reads `followRedirect`.
	const noFollow = options.disableFollowRedirect === true || options.followRedirect === false;
	const init = { method: options.method ?? 'GET', headers, redirect: forceFollow || !noFollow ? 'follow' : 'manual' };
	if (options.body !== undefined) init.body = JSON.stringify(options.body);

	const response = await fetch(url, init);
	const text = await response.text();
	let body;
	try {
		body = text ? JSON.parse(text) : undefined;
	} catch {
		body = text;
	}

	const flatHeaders = Object.fromEntries(response.headers.entries());

	if (response.status >= 400) {
		// What n8n's request helper throws for a non-2xx answer.
		const error = new Error(`Request failed with status code ${response.status}`);
		error.httpCode = response.status;
		error.response = { status: response.status, body, headers: flatHeaders };
		throw error;
	}

	if (options.returnFullResponse) {
		return { body, headers: flatHeaders, statusCode: response.status };
	}

	return body;
}

const credentialValues = { apiKey: API_KEY, baseUrl };

/** Set by the fallback test to simulate a transport that follows the 302. */
let forceFollow = false;

function makeContext({ params, items = [{ json: {} }], executionId = '4242', continueOnFail = false }) {
	return {
		getInputData: () => items,
		getNodeParameter: (name, index) => {
			const forItem = params[index] ?? params[0] ?? {};
			return Object.prototype.hasOwnProperty.call(forItem, name) ? forItem[name] : undefined;
		},
		getCredentials: async () => ({ ...credentialValues }),
		getExecutionId: () => executionId,
		continueOnFail: () => continueOnFail,
		getNode: () => ({
			id: 'node-1',
			name: 'Pinin',
			type: 'n8n-nodes-pinin.pinin',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		helpers: {
			httpRequestWithAuthentication: async function (credentialType, options) {
				return requestOnce.call(this, credentialType, options, credentialValues);
			},
		},
		logger: { debug() {}, info() {}, warn() {}, error() {} },
	};
}

const node = new Pinin();

async function run(params, options = {}) {
	return node.execute.call(makeContext({ params, ...options }));
}

function last() {
	return seen[seen.length - 1];
}

function reset() {
	seen.length = 0;
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

let pass = 0;
const failures = [];

async function check(name, fn) {
	try {
		await fn();
		pass += 1;
		console.log(`  ok   ${name}`);
	} catch (error) {
		failures.push(`${name}: ${error.message}`);
		console.log(`  FAIL ${name} — ${error.message}`);
	}
}

function equal(actual, expected, what) {
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
	}
}

function includes(haystack, needle, what) {
	if (!String(haystack ?? '').includes(needle)) {
		throw new Error(`${what}: expected ${JSON.stringify(needle)} in ${JSON.stringify(haystack)}`);
	}
}

console.log(`Pinin n8n node — testing against ${baseUrl}\n`);

// --- credential -----------------------------------------------------------

console.log('credential');
await check('credential is named pininApi and displays as "Pinin API"', () => {
	equal(credential.name, 'pininApi', 'name');
	equal(credential.displayName, 'Pinin API', 'displayName');
});

await check('apiKey is a required password field', () => {
	const apiKey = credential.properties.find((p) => p.name === 'apiKey');
	equal(apiKey.type, 'string', 'type');
	equal(apiKey.required, true, 'required');
	equal(apiKey.typeOptions?.password, true, 'typeOptions.password');
});

await check('baseUrl defaults to https://pinin.ai/api/v1 and is optional', () => {
	const baseUrlProperty = credential.properties.find((p) => p.name === 'baseUrl');
	equal(baseUrlProperty.default, 'https://pinin.ai/api/v1', 'default');
	equal(baseUrlProperty.required, false, 'required');
});

await check('authenticate sends Authorization: Bearer <apiKey>', () => {
	equal(credential.authenticate.type, 'generic', 'authenticate.type');
	const header = credential.authenticate.properties.headers.Authorization;
	includes(header, 'Bearer', 'header prefix');
	includes(header, 'apiKey', 'header references the key');
	equal(authenticatedHeaders(CREDENTIAL_TYPE, credentialValues).Authorization, `Bearer ${API_KEY}`, 'resolved header');
});

await check('credential test reports plan and credit balance', async () => {
	reset();
	const result = await credential.test.call(
		{
			logger: { debug() {}, info() {}, warn() {}, error() {} },
			helpers: {
				// The node now calls the non-deprecated `httpRequest` helper,
				// whose option key is `url` — the mock mirrors that.
				httpRequest: async (options) => requestOnce(CREDENTIAL_TYPE, options, credentialValues),
			},
		},
		{ id: '1', name: 'Pinin API', type: CREDENTIAL_TYPE, data: { apiKey: API_KEY, baseUrl } },
	);

	equal(result.status, 'OK', 'status');
	includes(result.message, 'enterprise', 'message names the plan');
	includes(result.message, '998', 'message names the credit balance');
	equal(last().path, '/account', 'path');
	equal(last().method, 'GET', 'method');
	equal(last().headers.authorization, `Bearer ${API_KEY}`, 'authorization');
});

// --- create ---------------------------------------------------------------

console.log('\nrestoration: create');

reset();
const createParams = [
	{
		resource: 'restoration',
		operation: 'create',
		imageUrl: ' https://example.com/family-photo.jpg ',
		mode: 'colorize',
		metadata: { order_id: 'A-10231' },
	},
];
const created = await run(createParams);
const createdRequest = last();

await check('POSTs to /restorations', () => {
	equal(createdRequest.method, 'POST', 'method');
	equal(createdRequest.path, '/restorations', 'path');
});

await check('forwards the credential Authorization header', () => {
	equal(createdRequest.headers.authorization, `Bearer ${API_KEY}`, 'authorization');
});

await check('sends Idempotency-Key derived from execution id + item index', () => {
	equal(createdRequest.headers['idempotency-key'], 'pinin-4242-0', 'idempotency-key');
});

await check('sends image_url, the chosen mode and metadata', () => {
	equal(createdRequest.body.image_url, 'https://example.com/family-photo.jpg', 'image_url');
	equal(createdRequest.body.mode, 'colorize', 'mode');
	equal(createdRequest.body.metadata, { order_id: 'A-10231' }, 'metadata');
});

await check('returns the job the API created', () => {
	equal(created[0].length, 1, 'item count');
	const job = created[0][0].json;
	equal(job.object, 'restoration', 'object');
	equal(job.status, 'pending', 'status');
	equal(job.id, 'job-1', 'id');
});

await check('an empty metadata object is omitted from the body', async () => {
	reset();
	await run([{ resource: 'restoration', operation: 'create', imageUrl: 'https://example.com/b.jpg', mode: 'upscale-only', metadata: '{}' }]);
	equal('metadata' in last().body, false, 'metadata present');
	equal(last().body.mode, 'upscale-only', 'mode');
});

// --- idempotency across items ---------------------------------------------

console.log('\nidempotency');

reset();
await run(
	[
		{ resource: 'restoration', operation: 'create', imageUrl: 'https://example.com/1.jpg', mode: 'all-in-one', metadata: {} },
		{ resource: 'restoration', operation: 'create', imageUrl: 'https://example.com/2.jpg', mode: 'all-in-one', metadata: {} },
	],
	{ items: [{ json: {} }, { json: {} }], executionId: '9001' },
);

await check('each item gets its own key inside one execution', () => {
	equal(seen.length, 2, 'request count');
	equal(seen[0].headers['idempotency-key'], 'pinin-9001-0', 'item 0');
	equal(seen[1].headers['idempotency-key'], 'pinin-9001-1', 'item 1');
});

await check('a retry of the same item reuses the same key', async () => {
	reset();
	await run(
		[{ resource: 'restoration', operation: 'create', imageUrl: 'https://example.com/1.jpg', mode: 'all-in-one', metadata: {} }],
		{ executionId: '9001' },
	);
	equal(last().headers['idempotency-key'], 'pinin-9001-0', 'retry key');
});

// --- get ------------------------------------------------------------------

console.log('\nrestoration: get / list / cancel / download');

reset();
const fetched = await run([{ resource: 'restoration', operation: 'get', restorationId: 'job-7' }]);

await check('GET /restorations/:id and returns the job', () => {
	equal(last().method, 'GET', 'method');
	equal(last().path, '/restorations/job-7', 'path');
	equal(fetched[0][0].json.id, 'job-7', 'id');
	equal(fetched[0][0].json.status, 'completed', 'status');
});

// --- list -----------------------------------------------------------------

reset();
const listed = await run([
	{
		resource: 'restoration',
		operation: 'list',
		limit: 5,
		status: 'completed',
		listMode: 'colorize',
		updatedSince: '2026-11-26T00:00:00Z',
	},
]);

await check('GET /restorations with limit, status, mode and updated_since', () => {
	equal(last().method, 'GET', 'method');
	equal(last().path, '/restorations', 'path');
	equal(last().query.limit, '5', 'limit');
	equal(last().query.status, 'completed', 'status');
	equal(last().query.mode, 'colorize', 'mode');
	equal(last().query.updated_since, '2026-11-26T00:00:00Z', 'updated_since');
});

await check('list emits one item per restoration', () => {
	equal(listed[0].length, 2, 'item count');
	equal(listed[0][0].json.id, 'job-1', 'first id');
	equal(listed[0][1].json.id, 'job-2', 'second id');
});

await check('unset filters are not sent as empty query params', async () => {
	reset();
	await run([{ resource: 'restoration', operation: 'list', limit: 10, status: '', listMode: '', updatedSince: '' }]);
	equal(Object.keys(last().query), ['limit'], 'query keys');
});

// --- cancel ---------------------------------------------------------------

reset();
const cancelled = await run([{ resource: 'restoration', operation: 'cancel', restorationId: 'job-9' }]);

await check('POST /restorations/:id/cancel and returns the cancelled job', () => {
	equal(last().method, 'POST', 'method');
	equal(last().path, '/restorations/job-9/cancel', 'path');
	equal(cancelled[0][0].json.error.code, 'cancelled', 'error.code');
});

// --- download -------------------------------------------------------------

reset();
const downloaded = await run([
	{ resource: 'restoration', operation: 'download', restorationId: 'job-3', image: 'original' },
]);

await check('GET /restorations/:id/download?image=original without following the 302', () => {
	equal(last().method, 'GET', 'method');
	equal(last().path, '/restorations/job-3/download', 'path');
	equal(last().query.image, 'original', 'image');
});

await check('download returns the signed URL from Location', () => {
	const item = downloaded[0][0].json;
	equal(item.id, 'job-3', 'id');
	equal(item.image, 'original', 'image');
	equal(item.url, `${origin}/signed/job-3-original.jpg?exp=1&sig=stub`, 'url');
});

// --- download, transport that follows the redirect -------------------------

console.log('\ndownload fallback');

reset();
forceFollow = true;
const followed = await run([
	{ resource: 'restoration', operation: 'download', restorationId: 'job-5', image: 'restored' },
]);
forceFollow = false;

await check('a followed redirect falls back to the signed URL on the job', () => {
	equal(seen[0].path, '/restorations/job-5/download', 'download path');
	equal(last().path, '/restorations/job-5', 'fallback path');
	equal(followed[0][0].json.url, 'https://images.pinin.ai/restored.jpg', 'url');
});

// --- account --------------------------------------------------------------

console.log('\naccount');

reset();
const account = await run([{ resource: 'account', operation: 'get' }]);

await check('GET /account returns plan and balance', () => {
	equal(last().method, 'GET', 'method');
	equal(last().path, '/account', 'path');
	equal(account[0][0].json.plan.tier, 'enterprise', 'plan.tier');
	equal(account[0][0].json.plan.credits, 998, 'plan.credits');
});

reset();
const usage = await run([{ resource: 'account', operation: 'getUsage', days: 7 }]);

await check('GET /usage?days=7', () => {
	equal(last().path, '/usage', 'path');
	equal(last().query.days, '7', 'days');
	equal(usage[0][0].json.totals.credits, 120, 'totals.credits');
});

// --- errors ---------------------------------------------------------------

console.log('\nerrors');

reset();
let thrown;
try {
	await run([
		{
			resource: 'restoration',
			operation: 'create',
			imageUrl: 'https://example.com/no-credits.jpg',
			mode: 'all-in-one',
			metadata: {},
		},
	]);
} catch (error) {
	thrown = error;
}

await check('an upstream 402 surfaces as a readable node error', () => {
	if (!thrown) throw new Error('expected execute() to throw');
	includes(thrown.message, 'insufficient_credits', 'message carries the stable code');
	includes(thrown.message, '402', 'message carries the status');
	includes(thrown.message, 'credit balance', 'message carries the API explanation');
	includes(thrown.message, 'req_stub_0001', 'message carries the request id');
});

await check('the API key never leaks into the error message', () => {
	if (!thrown) throw new Error('expected execute() to throw');
	if (thrown.message.includes(API_KEY)) throw new Error('the API key appears in the error message');
});

await check('continueOnFail turns the failure into an item, not a thrown error', async () => {
	reset();
	const result = await run(
		[
			{
				resource: 'restoration',
				operation: 'create',
				imageUrl: 'https://example.com/no-credits.jpg',
				mode: 'all-in-one',
				metadata: {},
			},
		],
		{ continueOnFail: true },
	);
	includes(result[0][0].json.error, 'insufficient_credits', 'item error');
});

// --- packaging ------------------------------------------------------------

console.log('\npackaging');

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

await check('package.json is a community node package', () => {
	equal(packageJson.name, 'n8n-nodes-pinin', 'name');
	equal(/^\d+\.\d+\.\d+$/.test(packageJson.version), true, 'version is semver');
	if (!packageJson.keywords.includes('n8n-community-node-package')) throw new Error('missing keyword');
	equal(packageJson.main, 'dist/index.js', 'main');
	equal(typeof packageJson.n8n, 'object', 'n8n block');
	equal(typeof packageJson.peerDependencies['n8n-workflow'], 'string', 'peerDependency');
	equal(typeof packageJson.devDependencies['n8n-workflow'], 'string', 'devDependency');
});

await check('the declared n8n paths exist in the build', () => {
	for (const relative of [...packageJson.n8n.nodes, ...packageJson.n8n.credentials]) {
		if (!existsSync(join(root, relative))) throw new Error(`${relative} is missing`);
	}
	if (!existsSync(join(root, 'dist/index.js'))) throw new Error('dist/index.js is missing');
});

await check('the codex file ships next to the compiled node', () => {
	const codex = JSON.parse(readFileSync(join(root, 'dist/nodes/Pinin/Pinin.node.json'), 'utf8'));
	equal(codex.node, 'n8n-nodes-pinin.pinin', 'codex.node');
});

// `n8n-workflow` is a peer dependency that the n8n runtime provides, so a
// require() of it is expected; the ruleset actively requires it for
// NodeConnectionTypes and the error classes. What must not happen is the node
// pulling in any *other* package — verified community nodes ship no runtime
// dependencies of their own.
await check('the compiled node requires only n8n-workflow at runtime', () => {
	const compiled = readFileSync(join(root, 'dist/nodes/Pinin/Pinin.node.js'), 'utf8');
	const required = [...compiled.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
	const foreign = required.filter((name) => name !== 'n8n-workflow' && !name.startsWith('.'));
	if (foreign.length) {
		throw new Error(`dist/nodes/Pinin/Pinin.node.js requires ${foreign.join(', ')} at runtime`);
	}
});

await check('every documented operation is reachable from the UI', () => {
	const operations = (resource) =>
		node.description.properties
			.filter((p) => p.name === 'operation' && p.displayOptions?.show?.resource?.includes(resource))
			.flatMap((p) => p.options.map((o) => o.value));

	equal(operations('restoration'), ['cancel', 'create', 'download', 'get', 'list'], 'restoration operations');
	equal(operations('account'), ['get', 'getUsage'], 'account operations');

	const modes = node.description.properties
		.filter((p) => p.name === 'mode')
		.flatMap((p) => p.options.map((o) => o.value));
	equal(modes, ['all-in-one', 'dust-scratch', 'colorize', 'deblur-upscale', 'upscale-only'], 'modes');
});

// ---------------------------------------------------------------------------

await new Promise((resolve) => server.close(resolve));

const total = pass + failures.length;
console.log(`\n${pass}/${total} checks passed`);

if (failures.length > 0) {
	console.log('\nfailures:');
	for (const failure of failures) console.log(`  - ${failure}`);
	process.exit(1);
}
