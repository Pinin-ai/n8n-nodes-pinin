import type { IAuthenticateGeneric, ICredentialTestFunction, ICredentialType, INodeProperties } from 'n8n-workflow';
export declare const DEFAULT_BASE_URL = "https://pinin.ai/api/v1";
/** The one place the credential type name is written down. */
export declare const PININ_CREDENTIAL_NAME = "pininApi";
export declare class PininApi implements ICredentialType {
    name: string;
    displayName: string;
    icon: ICredentialType['icon'];
    documentationUrl: string;
    properties: INodeProperties[];
    /**
     * Every request made through this credential carries
     * `Authorization: Bearer pnn_live_…`. `X-API-Key` is accepted by the API as
     * well, but only for clients that cannot set an Authorization header.
     */
    authenticate: IAuthenticateGeneric;
    /**
     * `GET /account` is the cheapest authenticated read the API serves, and it
     * stays readable on an empty balance on purpose, so a blocked account can
     * still find out that it is blocked. The answer names the plan and the
     * remaining credits, which is exactly what someone setting this up needs to
     * see — so the test reports both instead of a bare "connection ok".
     */
    test: ICredentialTestFunction;
}
