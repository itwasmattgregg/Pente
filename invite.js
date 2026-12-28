// Invite links: https://<site>/?room=CODE. Only builds and reads URLs; app.js decides
// what to do with them. Wrapped so nothing but PenteInvite becomes global.
(() => {
  const ROOM_PARAM = 'room';
  const ROOM_ID_PATTERN = /^[A-Z0-9]{4,12}$/;

  // Split a URL or search string without new URL(), which throws on malformed input
  function splitUrl(url) {
    const text = typeof url === 'string' ? url : '';
    const hashStart = text.indexOf('#');
    const beforeHash = hashStart === -1 ? text : text.slice(0, hashStart);
    const queryStart = beforeHash.indexOf('?');
    return {
      path: queryStart === -1 ? beforeHash : beforeHash.slice(0, queryStart),
      query: queryStart === -1 ? '' : beforeHash.slice(queryStart + 1),
      hash: hashStart === -1 ? '' : text.slice(hashStart),
    };
  }

  // The '?' matters: URLSearchParams removes one, which could be part of a name
  function parseQuery(query) {
    return new URLSearchParams(`?${query}`);
  }

  // The page's own address with the room code as its only parameter
  function buildInviteUrl(baseUrl, roomId) {
    const url = new URL(baseUrl);
    url.username = '';
    url.password = '';
    url.hash = '';
    url.search = new URLSearchParams({ [ROOM_PARAM]: roomId }).toString();
    return url.href;
  }

  // True even if the code is empty or invalid
  function hasRoomParam(url) {
    return parseQuery(splitUrl(url).query).has(ROOM_PARAM);
  }

  // The room code in a URL or search string, or null if there is no valid one
  function readRoomId(url) {
    const value = parseQuery(splitUrl(url).query).get(ROOM_PARAM);
    const roomId = (value || '').trim().toUpperCase();
    return ROOM_ID_PATTERN.test(roomId) ? roomId : null;
  }

  // Works on the raw text, so everything else in the URL stays exactly as it was
  function removeRoomParam(url) {
    const { path, query, hash } = splitUrl(url);
    const rest = query
      .split('&')
      .filter((pair) => !parseQuery(pair).has(ROOM_PARAM))
      .join('&');
    return path + (rest ? `?${rest}` : '') + hash;
  }

  const PenteInvite = { ROOM_ID_PATTERN, buildInviteUrl, hasRoomParam, readRoomId, removeRoomParam };

  if (typeof window !== 'undefined') {
    window.PenteInvite = PenteInvite;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PenteInvite;
  }
})();
