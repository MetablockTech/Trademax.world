/**
 * Kotak Neo session packing.
 *
 * Neo needs FOUR values on a live call — the OAuth access token, a session id
 * (`Sid` header), a view token (`Auth` header) and a server id (the `sId` query
 * parameter). The connection record has only four encrypted credential slots,
 * two of which are already spoken for (`accessToken`, `brokerClientId` for the
 * UCC), so the remaining three Neo values are packed as JSON into the generic
 * `apiKey` slot.
 *
 * Keeping the packing in one tiny module means the client, the auth provider
 * and the adapter all agree on the format, and a future credential-slot change
 * is a one-file edit.
 */

/** Pack the extra Neo session values for storage. */
function pack({ sid, serverId, viewToken }) {
  return JSON.stringify({ sid: sid || null, serverId: serverId || null, viewToken: viewToken || null });
}

/**
 * Unpack them again. Tolerates a missing/legacy value so a half-configured
 * connection produces a clear broker error later rather than a JSON crash here.
 */
function unpack(apiKey) {
  if (!apiKey) return { sid: null, serverId: null, viewToken: null };
  try {
    const d = JSON.parse(apiKey);
    return { sid: d.sid || null, serverId: d.serverId || null, viewToken: d.viewToken || null };
  } catch (_) {
    return { sid: null, serverId: null, viewToken: null };
  }
}

module.exports = { pack, unpack };
