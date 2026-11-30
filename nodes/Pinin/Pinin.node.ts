import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';

import { NodeConnectionTypes, NodeApiError, NodeOperationError } from 'n8n-workflow';

import { DEFAULT_BASE_URL, PININ_CREDENTIAL_NAME } from '../../credentials/PininApi.credentials';

/**
 * The five modes the API serves, copied from the published reference
 * (`src/lib/apiReference.ts`, `API_MODES`). A mode that is not in this list is
 * answered with `400 invalid_mode`, so the dropdown is the whole list rather
 * than a subset that hides options behind "additional fields".
 */
const RESTORATION_MODES = [
	{ name: 'Full Restoration (All in One)', value: 'all-in-one' },
	{ name: 'Dust and Scratch Removal', value: 'dust-scratch' },
	{ name: 'Colorization', value: 'colorize' },
	{ name: 'Deblur and Upscale', value: 'deblur-upscale' },
	{ name: 'Upscale', value: 'upscale-only' },
];

const STATUSES = [
	{ name: 'Any', value: '' },
	{ name: 'Pending', value: 'pending' },
	{ name: 'Processing', value: 'processing' },
	{ name: 'Completed', value: 'completed' },
	{ name: 'Failed', value: 'failed' },
];

/**
 * One request, one error shape. The API answers
 * `{ error: { type, code, message, param?, request_id } }` and the code is the
 * stable identifier, so the message a workflow author sees carries the code
 * verbatim — branching happens on that code, never on prose.
 */
export class Pinin implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Pinin',
		name: 'pinin',
		icon: { light: 'file:pinin.svg', dark: 'file:pinin.dark.svg' },
		group: ['transform'],
		usableAsTool: true,
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Restore, colorize, deblur and upscale photographs with the Pinin API. One credit per image, charged when the job settles and refunded if it fails.',
		defaults: {
			name: 'Pinin',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: PININ_CREDENTIAL_NAME,
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Account', value: 'account' },
					{ name: 'Restoration', value: 'restoration' },
				],
				default: 'restoration',
			},

			// ---------------------------------------------------------------
			// Restoration
			// ---------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['restoration'] } },
				options: [
					{
						name: 'Cancel',
						value: 'cancel',
						description: 'Cancel a job that has not started; nothing has been charged yet',
						action: 'Cancel a restoration',
					},
					{
						name: 'Create',
						value: 'create',
						description: 'Submit an image for restoration (one credit per image)',
						action: 'Create a restoration',
					},
					{
						name: 'Download Link',
						value: 'download',
						description: 'Resolve the short-lived signed download URL for a finished job',
						action: 'Get a download link',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Read one job and its current status',
						action: 'Get a restoration',
					},
					{
						name: 'List',
						value: 'list',
						description: 'List jobs, newest first',
						action: 'List restorations',
					},
				],
				default: 'create',
			},
			{
				displayName: 'Image URL',
				name: 'imageUrl',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'https://example.com/family-photo.jpg',
				description:
					'Public https URL of the image to restore. JPEG, PNG, WebP, GIF, TIFF, BMP, HEIC and AVIF are accepted, up to 20 MB.',
				displayOptions: { show: { resource: ['restoration'], operation: ['create'] } },
			},
			{
				displayName: 'Mode',
				name: 'mode',
				type: 'options',
				options: RESTORATION_MODES,
				default: 'all-in-one',
				description: 'What the pipeline should do to the photograph',
				displayOptions: { show: { resource: ['restoration'], operation: ['create'] } },
			},
			{
				displayName: 'Metadata',
				name: 'metadata',
				type: 'json',
				default: {},
				// Metadata is the caller's own object and the API puts no shape on
				// its values, so a typed parameter would either lie about what is
				// accepted or silently flatten nested JSON. `required` keeps the
				// open-ended-JSON warning away without changing that: the default
				// is `{}`, and `{}` is omitted from the request body.
				required: true,
				description:
					'Your own JSON object (up to 20 keys, 2 KB) stored on the job and echoed in webhook payloads. An empty object omits it.',
				displayOptions: { show: { resource: ['restoration'], operation: ['create'] } },
			},
			{
				displayName: 'Restoration ID',
				name: 'restorationId',
				type: 'string',
				default: '',
				required: true,
				placeholder: '0b04150b-f216-4284-b77a-be1b1e0c373e',
				description: 'The ID of the job',
				displayOptions: {
					show: {
						resource: ['restoration'],
						operation: ['get', 'cancel', 'download'],
					},
				},
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { resource: ['restoration'], operation: ['list'] } },
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: STATUSES,
				default: '',
				description: 'Only jobs in this state',
				displayOptions: { show: { resource: ['restoration'], operation: ['list'] } },
			},
			{
				displayName: 'Mode',
				name: 'listMode',
				type: 'options',
				options: [{ name: 'Any', value: '' }, ...RESTORATION_MODES],
				default: '',
				description: 'Only jobs run in this mode',
				displayOptions: { show: { resource: ['restoration'], operation: ['list'] } },
			},
			{
				displayName: 'Updated Since',
				name: 'updatedSince',
				type: 'string',
				default: '',
				placeholder: '2026-11-26T00:00:00Z',
				description:
					'ISO 8601 instant. Only jobs touched at or after it — the sweep a polling workflow runs to reconcile what it missed.',
				displayOptions: { show: { resource: ['restoration'], operation: ['list'] } },
			},
			{
				displayName: 'Image',
				name: 'image',
				type: 'options',
				options: [
					{ name: 'Restored', value: 'restored' },
					{ name: 'Original', value: 'original' },
				],
				default: 'restored',
				description: 'Which file the link should point at',
				displayOptions: { show: { resource: ['restoration'], operation: ['download'] } },
			},

			// ---------------------------------------------------------------
			// Account
			// ---------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['account'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Plan, credit balance, batch cap, concurrency and key limits',
						action: 'Get the account',
					},
					{
						name: 'Get Usage',
						value: 'getUsage',
						description: 'Requests, restorations and credits per day',
						action: 'Get usage',
					},
				],
				default: 'get',
			},
			{
				displayName: 'Days',
				name: 'days',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 90 },
				default: 30,
				description: 'Size of the window, 1–90 days',
				displayOptions: { show: { resource: ['account'], operation: ['getUsage'] } },
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const credentials = await this.getCredentials(PININ_CREDENTIAL_NAME);
		const apiKey = String(credentials.apiKey ?? '');
		const baseUrl = String(credentials.baseUrl ?? '').trim() || DEFAULT_BASE_URL;
		const executionId = readExecutionId(this);

		for (let i = 0; i < items.length; i++) {
			const resource = this.getNodeParameter('resource', i) as string;
			const operation = this.getNodeParameter('operation', i) as string;

			try {
				if (resource === 'account') {
					const account = await callPininApi(this, baseUrl, {
						method: 'GET',
						path: operation === 'getUsage' ? '/usage' : '/account',
						qs:
							operation === 'getUsage'
								? { days: Number(param(this, 'days', i, 30)) }
								: undefined,
					});

					returnData.push({ json: account as IDataObject, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'create') {
					const imageUrl = String(this.getNodeParameter('imageUrl', i) as string).trim();
					if (!imageUrl) {
						throw new NodeOperationError(
							this.getNode(),
							'The "Image URL" parameter is required — a public https URL of the photograph to restore.',
							{ itemIndex: i },
						);
					}

					const mode = String(param(this, 'mode', i, 'all-in-one'));
					const metadata = parseMetadata(this, i, param(this, 'metadata', i, '{}'));

					const body: IDataObject = { image_url: imageUrl, mode };
					if (metadata) body.metadata = metadata;

					// A retried submit without an idempotency key is a second
					// charge for the same photograph. The execution id plus the
					// item index is stable across retries of this execution and
					// unique per item, so a retry returns the first job instead.
					const idempotencyKey = buildIdempotencyKey(executionId, i);

					const job = await callPininApi(this, baseUrl, {
						method: 'POST',
						path: '/restorations',
						body,
						headers: { 'Idempotency-Key': idempotencyKey },
					});

					returnData.push({ json: job as IDataObject, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'get') {
					const id = requireId(this, 'restorationId', i);
					const job = await callPininApi(this, baseUrl, {
						method: 'GET',
						path: `/restorations/${encodeURIComponent(id)}`,
					});

					returnData.push({ json: job as IDataObject, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'list') {
					const qs: IDataObject = {};
					qs.limit = Number(param(this, 'limit', i, 20));

					const status = String(param(this, 'status', i, '')).trim();
					if (status) qs.status = status;

					const mode = String(param(this, 'listMode', i, '')).trim();
					if (mode) qs.mode = mode;

					const updatedSince = String(param(this, 'updatedSince', i, '')).trim();
					if (updatedSince) qs.updated_since = updatedSince;

					const page = (await callPininApi(this, baseUrl, {
						method: 'GET',
						path: '/restorations',
						qs,
					})) as { data?: IDataObject[]; has_more?: boolean };

					const jobs = Array.isArray(page?.data) ? page.data : [];
					for (const job of jobs) {
						returnData.push({ json: job, pairedItem: { item: i } });
					}

					// A page with no jobs still has to produce an item, otherwise
					// the branch silently ends and downstream nodes never run.
					if (jobs.length === 0) {
						returnData.push({
							json: { object: 'list', data: [], has_more: Boolean(page?.has_more) },
							pairedItem: { item: i },
						});
					}
					continue;
				}

				if (operation === 'cancel') {
					const id = requireId(this, 'restorationId', i);
					const job = await callPininApi(this, baseUrl, {
						method: 'POST',
						path: `/restorations/${encodeURIComponent(id)}/cancel`,
					});

					returnData.push({ json: job as IDataObject, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'download') {
					const id = requireId(this, 'restorationId', i);
					const image = String(param(this, 'image', i, 'restored'));

					// The route answers 302 with a short-lived signed URL, and the
					// transport must not chase it: following the redirect would pull
					// the image bytes into the execution data instead of the link.
					let location: string | undefined;

					try {
						const response = await callPininApi(this, baseUrl, {
							method: 'GET',
							path: `/restorations/${encodeURIComponent(id)}/download`,
							qs: { image },
							returnFullResponse: true,
							followRedirect: false,
						});

						location = readLocation(response);
					} catch (error) {
						// Some transports reject a 3xx instead of returning it; the
						// Location header is still on the error's response.
						location = readLocation(error);

						if (!location && (error as RequestFailure)?.httpCode === undefined) {
							throw new NodeApiError(this.getNode(), error as JsonObject, {
								itemIndex: i,
							});
						}
					}

					// Either the transport followed the redirect or refused it
					// without exposing the header. `GET /restorations/:id` returns
					// the same signed image URL, so the operation still answers a
					// link rather than an error.
					if (!location) {
						const job = (await callPininApi(this, baseUrl, {
							method: 'GET',
							path: `/restorations/${encodeURIComponent(id)}`,
						})) as { images?: Record<string, { url?: string } | null> };

						location = job?.images?.[image]?.url ?? job?.images?.restored?.url;
					}

					if (!location) {
						throw new NodeOperationError(
							this.getNode(),
							`Pinin API returned no download location for restoration ${id}. The job may not be finished yet.`,
							{ itemIndex: i },
						);
					}

					returnData.push({
						json: { id, image, url: location },
						pairedItem: { item: i },
					});
					continue;
				}

				throw new NodeOperationError(
					this.getNode(),
					`Unsupported operation "${operation}" on resource "${resource}".`,
					{ itemIndex: i },
				);
			} catch (error) {
				const message = describeError(error, apiKey);

				if (this.continueOnFail()) {
					returnData.push({ json: { error: message }, pairedItem: { item: i } });
					continue;
				}

				// The message already names the API error code and is scrubbed of the
				// key; NodeOperationError is what the editor knows how to render.
				throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

// ---------------------------------------------------------------------------
// Request plumbing
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/**
 * What a failed request looks like by the time it reaches us: n8n's transport
 * has moved the parsed answer between `body`, `data`, `response` and `cause`
 * across versions, so every one of those homes is declared here once.
 */
interface RequestFailure {
	message?: string;
	httpCode?: number;
	statusCode?: number;
	headers?: Record<string, string>;
	body?: unknown;
	data?: unknown;
	response?: {
		status?: number;
		headers?: Record<string, string>;
		body?: unknown;
		data?: unknown;
	};
	cause?: {
		httpCode?: number;
		headers?: Record<string, string>;
		body?: unknown;
		response?: {
			headers?: Record<string, string>;
			body?: unknown;
			data?: unknown;
		};
	};
	error?: {
		body?: unknown;
		response?: {
			body?: unknown;
			data?: unknown;
		};
	};
	context?: { data?: unknown };
}

/** The API's error envelope. `code` is the stable identifier. */
interface PininErrorBody {
	code?: string;
	message?: string;
	param?: string;
	request_id?: string;
}

interface PininRequest {
	method: 'GET' | 'POST';
	path: string;
	body?: IDataObject;
	qs?: IDataObject;
	headers?: IDataObject;
	returnFullResponse?: boolean;
	followRedirect?: boolean;
}

/**
 * One call site for every request. The credential carries the Authorization
 * header (`Bearer pnn_live_…`), so it is never assembled here — which also
 * means it can never be logged from here.
 */
async function callPininApi(
	context: IExecuteFunctions,
	baseUrl: string,
	spec: PininRequest,
): Promise<unknown> {
	const options: IHttpRequestOptions = {
		url: `${baseUrl.replace(/\/+$/, '')}${spec.path}`,
		method: spec.method,
		headers: {
			Accept: 'application/json',
			...(spec.headers ?? {}),
		},
		json: true,
		timeout: 120_000,
	};

	if (spec.body) {
		options.body = spec.body;
		options.headers = { ...options.headers, 'Content-Type': 'application/json' };
	}

	if (spec.qs && Object.keys(spec.qs).length > 0) {
		options.qs = spec.qs;
	}

	if (spec.returnFullResponse) {
		options.returnFullResponse = true;
		// `disableFollowRedirect` is the 2.x switch; `followRedirect` is what
		// the 1.x transport reads. Both are set so the 302 stays a link on
		// either side of that change.
		options.disableFollowRedirect = true;
		(options as IHttpRequestOptions & { followRedirect?: boolean }).followRedirect =
			spec.followRedirect ?? false;
	}

	return context.helpers.httpRequestWithAuthentication.call(
		context,
		PININ_CREDENTIAL_NAME,
		options,
	);
}

/**
 * `getNodeParameter` returns whatever n8n stored, which for a parameter the
 * user never touched is the declared default — but an expression can still
 * resolve to an empty string. One place to decide what "unset" means.
 */
function param<T>(context: IExecuteFunctions, name: string, index: number, fallback: T): T {
	const value = context.getNodeParameter(name, index) as T | null | undefined;
	if (value === undefined || value === null || value === '') return fallback;
	return value;
}

function readExecutionId(context: IExecuteFunctions): string {
	const maybe = context as IExecuteFunctions & { getExecutionId?: () => string | number };
	if (typeof maybe.getExecutionId === 'function') {
		const id = maybe.getExecutionId();
		if (id !== undefined && id !== null && String(id).length > 0) return String(id);
	}
	return 'manual';
}

/**
 * Stable across retries of the same execution, distinct per item, and 1–128
 * printable ASCII characters — the window the API accepts for
 * `Idempotency-Key` (`400 invalid_idempotency_key` otherwise).
 */
export function buildIdempotencyKey(executionId: string, itemIndex: number): string {
	return `pinin-${executionId}-${itemIndex}`.replace(/[^\x20-\x7E]/g, '_').slice(0, 128);
}

function requireId(context: IExecuteFunctions, name: string, index: number): string {
	const value = String(context.getNodeParameter(name, index) ?? '').trim();
	if (!value) {
		throw new NodeOperationError(context.getNode(), `The "${name}" parameter is required.`, {
			itemIndex: index,
		});
	}
	return value;
}

function parseMetadata(
	context: IExecuteFunctions,
	index: number,
	value: unknown,
): IDataObject | undefined {
	if (value === undefined || value === null || value === '') return undefined;

	let parsed: unknown = value;

	if (typeof value === 'string') {
		const text = value.trim();
		if (!text) return undefined;
		try {
			parsed = JSON.parse(text);
		} catch {
			throw new NodeOperationError(context.getNode(), 'The "metadata" field is not valid JSON.', {
				itemIndex: index,
			});
		}
	}

	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new NodeOperationError(context.getNode(), 'The "metadata" field must be a JSON object.', {
			itemIndex: index,
		});
	}

	if (Object.keys(parsed as Record<string, unknown>).length === 0) return undefined;

	return parsed as IDataObject;
}

function readLocation(value: unknown): string | undefined {
	const candidate = value as RequestFailure | undefined;
	if (!candidate) return undefined;

	const headers =
		candidate.headers ??
		candidate.response?.headers ??
		candidate.cause?.response?.headers ??
		candidate.cause?.headers;

	const header = headers?.location ?? headers?.Location;
	if (typeof header === 'string' && header.trim().length > 0) return header.trim();

	const body = candidate.body ?? candidate.response?.body ?? candidate.data;
	if (typeof body === 'string' && /^https?:\/\//.test(body.trim())) return body.trim();

	return undefined;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Turn whatever the request helper threw into one readable line. n8n wraps a
 * non-2xx answer in a NodeApiError, and where the parsed body ends up has
 * moved between versions, so every plausible home is checked.
 */
function describeError(error: unknown, apiKey: string): string {
	const err = error as RequestFailure | undefined;

	const status =
		err?.httpCode ?? err?.statusCode ?? err?.response?.status ?? err?.cause?.httpCode ?? undefined;

	const apiError = findApiError(err);

	let message: string;

	if (apiError) {
		const parts = [`Pinin API error${status ? ` ${status}` : ''}: ${apiError.code ?? 'unknown'}`];
		if (apiError.message) parts.push(`— ${apiError.message}`);
		if (apiError.param) parts.push(`(param: ${apiError.param})`);
		if (apiError.request_id) parts.push(`[request_id: ${apiError.request_id}]`);
		message = parts.join(' ');
	} else if (status) {
		message = `Pinin API answered HTTP ${status}. Check the API key, the base URL and the account's plan.`;
	} else {
		message = `Pinin API request failed: ${err?.message ?? String(error)}`;
	}

	return sanitize(message, apiKey);
}

function findApiError(err: RequestFailure | undefined): PininErrorBody | undefined {
	if (!err) return undefined;

	const candidates: unknown[] = [
		err.response?.body,
		err.response?.data,
		err.body,
		err.data,
		err.cause?.response?.body,
		err.cause?.response?.data,
		err.cause?.body,
		err.error?.response?.body,
		err.error?.response?.data,
		err.error?.body,
		err.context?.data,
	];

	for (const candidate of candidates) {
		const found = errorEnvelope(candidate);
		if (found) return found;
	}

	// NodeApiError sometimes keeps the JSON answer in `message`.
	if (typeof err.message === 'string') {
		const found = errorEnvelope(err.message);
		if (found) return found;
	}

	return undefined;
}

/** `{ error: { code, message, … } }`, from an object or from JSON text. */
function errorEnvelope(value: unknown): PininErrorBody | undefined {
	const parsed = asObject(value);
	if (!parsed) return undefined;

	const envelope = parsed.error;
	if (envelope && typeof envelope === 'object') return envelope as PininErrorBody;

	return undefined;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
	if (value && typeof value === 'object') return value as Record<string, unknown>;
	if (typeof value === 'string' && value.trim().startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(value);
			return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

function sanitize(message: string, apiKey: string): string {
	const trimmed = apiKey.trim();
	return trimmed ? message.split(trimmed).join('[redacted]') : message;
}
