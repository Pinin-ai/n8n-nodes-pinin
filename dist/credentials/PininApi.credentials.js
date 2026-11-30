"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PininApi = exports.PININ_CREDENTIAL_NAME = exports.DEFAULT_BASE_URL = void 0;
exports.DEFAULT_BASE_URL = 'https://pinin.ai/api/v1';
/** The one place the credential type name is written down. */
exports.PININ_CREDENTIAL_NAME = 'pininApi';
/**
 * Anything a Pinin API key can see is scoped to the account that minted it, so
 * the only thing a credential needs to carry is the key itself and, for
 * self-hosted proxies or a staging deployment, the base URL.
 *
 * The key is `pnn_live_…`. It is minted in the Pinin dashboard and can only be
 * minted by an active Enterprise plan, which is also what the API checks on
 * every restoration request — see https://pinin.ai/developers/docs.
 */
class PininApi {
    constructor() {
        this.name = exports.PININ_CREDENTIAL_NAME;
        this.displayName = 'Pinin API';
        this.icon = { light: 'file:pinin.svg', dark: 'file:pinin.dark.svg' };
        this.documentationUrl = 'https://pinin.ai/developers/docs';
        this.properties = [
            {
                displayName: 'API Key',
                name: 'apiKey',
                type: 'string',
                typeOptions: { password: true },
                default: '',
                required: true,
                placeholder: 'pnn_live_…',
                description: 'Your Pinin API key. Create one at https://pinin.ai/dashboard under API keys. Only an account with an active Enterprise plan can mint a key.',
            },
            {
                displayName: 'Base URL',
                name: 'baseUrl',
                type: 'string',
                default: exports.DEFAULT_BASE_URL,
                required: false,
                description: 'Leave the default unless you are pointed at a proxy or a staging deployment of the Pinin API.',
            },
        ];
        /**
         * Every request made through this credential carries
         * `Authorization: Bearer pnn_live_…`. `X-API-Key` is accepted by the API as
         * well, but only for clients that cannot set an Authorization header.
         */
        this.authenticate = {
            type: 'generic',
            properties: {
                headers: {
                    Authorization: '=Bearer {{$credentials.apiKey}}',
                },
            },
        };
        /**
         * `GET /account` is the cheapest authenticated read the API serves and it stays
         * readable on an empty balance on purpose, so the test fails only on a bad key
         * or a wrong base URL — never on an account that has run out of credits.
         *
         * Declarative on purpose. The verification gate reads the packaged credential
         * and only recognises a `request`-based test; a custom test function reports as
         * "Missing credential test" however well it behaves in the editor.
         */
        this.test = {
            request: {
                baseURL: '={{$credentials.baseUrl}}',
                url: '/account',
                method: 'GET',
            },
        };
    }
}
exports.PininApi = PininApi;
