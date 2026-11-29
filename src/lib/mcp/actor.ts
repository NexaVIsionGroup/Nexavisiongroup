import { AsyncLocalStorage } from "async_hooks";

/**
 * Who the Claude connector is acting for, during one tool call. Only src/app/api/mcp sets it, after checking the
 * admin's sign-in token. Handlers that look up the signed-in admin from browser cookies (requireBooksAdmin) read this
 * first, because a connector call has no browser cookies.
 */
export const connectorActor = new AsyncLocalStorage<{ email: string; name: string }>();
