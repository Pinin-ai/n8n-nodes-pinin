import type {
	IAuthenticateGeneric,
	ICredentialTestFunction,
	ICredentialTestFunctions,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';

export const DEFAULT_BASE_URL = 'https://pinin.ai/api/v1';

/** The one place the credential type name is written down. */
export const PININ_CREDENTIAL_NAME = 'pininApi';

/**
 * Anything a Pinin API key can see is scoped to the account that minted it, so
 * the only thing a credential needs to carry is the key itself and, for
 * self-hosted proxies or a staging deployment, the base URL.
 *
 * The key is `pnn_live_…`. It is minted in the Pinin dashboard and can only be
 * minted by an active Enterprise plan, which is also what the API checks on
 * every restoration request — see https://pinin.ai/developers/docs.
 */
/** The account answer the credential test reads. */
interface PininAccount {
	plan?: { tier?: string; status?: string; credits?: number };
	body?: unknown;
	data?: unknown;
}

/** What a failed credential-test request looks like from the transport. */
interface CredentialFailure {
	message?: string;
	httpCode?: number;
	statusCode?: number;
	body?: unknown;
	data?: unknown;
	response?: { status?: number; body?: unknown; data?: unknown };
	cause?: { response?: { body?: unknown; data?: unknown } };
}

/** The API's error envelope. `code` is the stable identifier. */
interface PininErrorBody {
	code?: string;
	message?: string;
	request_id?: string;
}

export class PininApi implements ICredentialType {
	name = PININ_CREDENTIAL_NAME;

	displayName = 'Pinin API';

	icon: ICredentialType['icon'] = { light: 'file:pinin.svg', dark: 'file:pinin.dark.svg' };

	documentationUrl = 'https://pinin.ai/developers/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'pnn_live_…',
			description:
				'Your Pinin API key. Create one at https://pinin.ai/dashboard under API keys. Only an account with an active Enterprise plan can mint a key.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: DEFAULT_BASE_URL,
			required: false,
			description:
				'Leave the default unless you are pointed at a proxy or a staging deployment of the Pinin API.',
		},
	];

	/**
	 * Every request made through this credential carries
	 * `Authorization: Bearer pnn_live_…`. `X-API-Key` is accepted by the API as
	 * well, but only for clients that cannot set an Authorization header.
	 */
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	/**
	 * `GET /account` is the cheapest authenticated read the API serves, and it
	 * stays readable on an empty balance on purpose, so a blocked account can
	 * still find out that it is blocked. The answer names the plan and the
	 * remaining credits, which is exactly what someone setting this up needs to
	 * see — so the test reports both instead of a bare "connection ok".
	 */
	test: ICredentialTestFunction = async function (
		this: ICredentialTestFunctions,
		credential,
	) {
		const data = (credential.data ?? {}) as Record<string, unknown>;
		const apiKey = String(data.apiKey ?? '').trim();
		const baseUrl = String(data.baseUrl ?? '').trim() || DEFAULT_BASE_URL;
		const url = `${baseUrl.replace(/\/+$/, '')}/account`;

		if (!apiKey) {
			return { status: 'Error', message: 'An API key is required. Keys start with pnn_live_.' };
		}

		try {
			// `ICredentialTestFunctions` still types only the deprecated `request`
		// helper; the runtime has carried `httpRequest` for years and the
		// community-node ruleset requires it, so the narrow cast is the type
		// catching up, not a behaviour change.
		const { httpRequest } = this.helpers as unknown as {
			httpRequest: (options: IHttpRequestOptions) => Promise<unknown>;
		};

		const response = await httpRequest({
				method: 'GET',
				url,
				headers: {
					Authorization: `Bearer ${apiKey}`,
					Accept: 'application/json',
				},
				json: true,
			});

			const account = unwrap(response);
			const plan = account?.plan ?? {};
			const tier = plan.tier ?? 'unknown';
			const status = plan.status ?? 'unknown';
			const credits = typeof plan.credits === 'number' ? plan.credits : 'unknown';

			return {
				status: 'OK',
				message: `Connected to the Pinin API. Plan: ${tier} (${status}). Credits available: ${credits}.`,
			};
		} catch (error) {
			return { status: 'Error', message: describeTestFailure(error, apiKey) };
		}
	};
}

function unwrap(response: unknown): PininAccount | undefined {
	if (!response) return undefined;

	// A transport that did not parse the body hands back the raw JSON text.
	if (typeof response === 'string') {
		try {
			const parsed: unknown = JSON.parse(response);
			return parsed && typeof parsed === 'object' ? (parsed as PininAccount) : undefined;
		} catch {
			return undefined;
		}
	}

	if (typeof response !== 'object') return undefined;

	const candidate = response as PininAccount;

	if (candidate.plan) return candidate;
	if (candidate.body && typeof candidate.body === 'object') return candidate.body as PininAccount;
	if (candidate.data && typeof candidate.data === 'object') return candidate.data as PininAccount;

	return candidate;
}

function describeTestFailure(error: unknown, apiKey: string): string {
	const err = error as CredentialFailure | undefined;

	const body =
		err?.response?.body ?? err?.response?.data ?? err?.body ?? err?.data ?? err?.cause?.response?.body;

	const apiError =
		body && typeof body === 'object' ? (body as { error?: PininErrorBody }).error : undefined;

	const status = err?.httpCode ?? err?.statusCode ?? err?.response?.status;

	let message: string;

	if (apiError && typeof apiError === 'object') {
		message = `Pinin API rejected the request: ${apiError.code ?? 'error'} — ${apiError.message ?? 'no message'}${apiError.request_id ? ` (request_id: ${apiError.request_id})` : ''}`;
	} else if (status) {
		message = `Pinin API answered HTTP ${status}. Check the key and the base URL.`;
	} else {
		message = `Could not reach the Pinin API: ${err?.message ?? String(error)}`;
	}

	// A credential test message is shown in the UI and copied into support
	// threads; the key must never be part of it.
	return apiKey ? message.split(apiKey).join('[redacted]') : message;
}
