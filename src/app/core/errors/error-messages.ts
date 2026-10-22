import { AppError } from './app-error';

/** What the user sees: a headline, an explanation and an optional grounded hint. */
export interface ErrorMessage {
  title: string;
  detail?: string;
  hint?: string;
}

/** Context the backend does not repeat in every error. */
export interface ErrorTarget {
  host?: string;
  port?: number;
  timeoutMs?: number;
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|::1|\[::1\])$/i;

/**
 * UI wording for AppErrors (UX_SPEC §4). Rust classifies (`category`, `reason`); this
 * decides the words. Driver text is never the headline; it stays in the details view.
 */
export function describeError(error: AppError, target: ErrorTarget = {}): ErrorMessage {
  const at = target.host ? `${target.host}${target.port ? `:${target.port}` : ''}` : 'the server';
  const seconds = target.timeoutMs
    ? `${Math.round(target.timeoutMs / 100) / 10} s`
    : 'the time limit';
  switch (error.category) {
    case 'authentication':
      return {
        title: 'Could not authenticate with this account',
        detail:
          error.reason === 'auth_plugin'
            ? 'The server asked for an authentication method Threshold SQL does not allow.'
            : undefined,
        hint: error.suggestion,
      };
    case 'connection':
      switch (error.reason) {
        case 'refused':
          return {
            title: 'Connection refused',
            detail: `Nothing accepted the connection on ${at}.`,
            hint: 'Check that MySQL is running and that the host and port are right.',
          };
        case 'unreachable':
          return { title: 'Host unreachable', detail: `There is no network route to ${at}.` };
        case 'dns_or_io':
          return {
            title: 'Host not found',
            detail: `${target.host ?? 'The host name'} could not be resolved or reached.`,
            hint: 'Check the host name for typos.',
          };
        case 'too_many_connections':
          return {
            title: 'The server has too many connections',
            detail: 'MySQL refused a new connection because a connection limit was reached.',
          };
        case 'host_blocked':
          return {
            title: 'This computer is blocked by the server',
            detail: 'MySQL blocked this host after repeated connection errors.',
          };
        case 'server_shutdown':
          return { title: 'The server is shutting down' };
        default:
          return {
            title: 'Could not reach the database server',
            detail: `The connection to ${at} failed.`,
          };
      }
    case 'timeout':
      if (error.phase === 'connect' || error.phase === 'authenticate') {
        return {
          title: 'No response from the server',
          detail: `${at} did not answer within ${seconds}.`,
          hint: 'Check the host, port and any firewall or VPN between you and the server.',
        };
      }
      return { title: error.summary };
    case 'tls': {
      const local = target.host !== undefined && LOOPBACK.test(target.host);
      switch (error.reason) {
        case 'certificate':
          return {
            title: "The server's certificate could not be verified",
            detail:
              'The connection was not made. Threshold SQL never falls back to a weaker TLS mode on its own.',
            hint: local
              ? 'Local MySQL servers usually use a self-signed certificate. If you trust this server, choose “Required (no verification)”.'
              : undefined,
          };
        case 'server_requires_tls':
          return {
            title: 'The server requires an encrypted connection',
            hint: 'Choose a TLS mode other than “Disabled”.',
          };
        case 'server_without_tls':
          return {
            title: 'The server does not offer TLS',
            detail: 'The connection was not made, because this profile requires TLS.',
          };
        default:
          return { title: 'The secure connection could not be established' };
      }
    }
    case 'permission':
      return error.reason === 'host_not_allowed'
        ? { title: 'This account may not connect from this computer' }
        : { title: 'This account is not allowed to do that' };
    case 'sql':
      return error.reason === 'unknown_database'
        ? { title: 'Default schema not found', hint: error.suggestion }
        : { title: error.summary, hint: error.suggestion };
    case 'storage':
      return error.reason === 'keyring_unavailable'
        ? {
            title: 'The system keychain is not available',
            detail: 'The password was not saved anywhere.',
            hint: 'You can keep it for this session only, or unlock the keychain and try again.',
          }
        : { title: error.summary };
    default:
      return { title: error.summary, hint: error.suggestion };
  }
}
