/**
 * Authorize an exact `webServer` route across both DSH 0.2.x (`connection.requestRejection`)
 * and DSH 0.3.x (WebServer route-level `auth: 'required'` passing `peer`, plus `connection.admit`).
 */
export function authorizeWebRoute(connection, req, peer, { requireOwner = false } = {}) {
  if (typeof connection?.requestRejection === 'function') {
    const rejected = connection.requestRejection(req);
    if (rejected !== undefined) return { rejected };
  }
  let activePeer = peer;
  if (activePeer === undefined && typeof connection?.admit === 'function') {
    const admission = connection.admit(req);
    if (admission && typeof admission === 'object') {
      if ('rejection' in admission && admission.rejection !== undefined) return { rejected: admission.rejection };
      activePeer = admission.peer;
    }
  }
  if (requireOwner) {
    if (activePeer?.principal?.kind !== 'owner') {
      if (typeof connection?.admit === 'function' || peer !== undefined) return { rejected: 403 };
    }
  } else if (activePeer === undefined && typeof connection?.requestRejection !== 'function' && typeof connection?.admit === 'function') {
    return { rejected: 401 };
  }
  return { peer: activePeer };
}
