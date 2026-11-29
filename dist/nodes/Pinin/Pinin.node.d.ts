import type { IExecuteFunctions, INodeExecutionData, INodeType, INodeTypeDescription } from 'n8n-workflow';
/**
 * One request, one error shape. The API answers
 * `{ error: { type, code, message, param?, request_id } }` and the code is the
 * stable identifier, so the message a workflow author sees carries the code
 * verbatim — branching happens on that code, never on prose.
 */
export declare class Pinin implements INodeType {
    description: INodeTypeDescription;
    execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]>;
}
/**
 * Stable across retries of the same execution, distinct per item, and 1–128
 * printable ASCII characters — the window the API accepts for
 * `Idempotency-Key` (`400 invalid_idempotency_key` otherwise).
 */
export declare function buildIdempotencyKey(executionId: string, itemIndex: number): string;
