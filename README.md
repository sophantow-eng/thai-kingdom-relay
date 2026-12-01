# thai-kingdom-relay

Room relay for the Thai strategy game ศึกอาณาจักร. The match runs on the host's device
(host-authoritative lockstep); this server only matches players by a 5-character room code and
forwards packets over WebSocket, so friends can play over the internet without port forwarding.

- `node server.js` (uses `PORT`, default 10000)
- `node test.js` against a local server on port 10077 (`RELAY=ws://...` to override)

Protocol details are at the top of `server.js`.
