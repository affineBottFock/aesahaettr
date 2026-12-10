/**
 * Deny-all slot on the session boundary.
 *
 * The default mediator and the node share a machine. This stage ships the slot,
 * not a filter. Named policies the client may mount later, none of which are
 * implemented here:
 *
 * - `deny-all` — mounted now. No egress.
 * - `host-allowlist` — metadata only. Not implemented.
 * - `payload-opt-in` — may forward payload text. Not implemented.
 */

export type GatekeeperPolicy = "deny-all" | "host-allowlist" | "payload-opt-in";

export const DEFAULT_GATEKEEPER: GatekeeperPolicy = "deny-all";

/** The only mounted policy refuses every egress. Other names are reserved slots. */
export function gatekeeperAllowsEgress(policy: GatekeeperPolicy = DEFAULT_GATEKEEPER): boolean {
  switch (policy) {
    case "deny-all":
    case "host-allowlist":
    case "payload-opt-in":
      return false;
  }
}
