const net = require('net');

function isAllowedLocalRequest(req, port) {
    const allowed = [`localhost:${port}`, `127.0.0.1:${port}`];
    return allowed.includes(req.headers.host) &&
        (!req.headers.origin || allowed.some(host=>req.headers.origin===`http://${host}`)) &&
        req.headers['sec-fetch-site'] !== 'cross-site';
}
// The window opens http://localhost:<port>, which Chromium may resolve to ::1
// first. A port another program holds on the IPv6 loopback only (many dev
// servers do) counts as busy, or that program's page would load in place of
// the game (CROSSCUT-10). No IPv6 on the machine: nothing to collide with.
function ipv6LoopbackBusy(port) {
    if (!port) return Promise.resolve(false); // 0 = any free port
    return new Promise(resolve => {
        const probe = net.createServer();
        probe.once('error', error => resolve(error.code === 'EADDRINUSE'));
        probe.listen(port, '::1', () => probe.close(() => resolve(false)));
    });
}
function listenLoopback(server, port = 3000, lastPort = 3010) {
    return ipv6LoopbackBusy(port).then(busy => {
        if (busy) {
            if (port < lastPort) return listenLoopback(server, port + 1, lastPort);
            const error = new Error(`listen EADDRINUSE: address already in use ::1:${port}`);
            error.code = 'EADDRINUSE';
            throw error;
        }
        return new Promise((resolve, reject) => {
            const onListening = () => { server.removeListener('error', onError); resolve(server); };
            const onError = error => {
                server.removeListener('listening', onListening);
                if (error.code === 'EADDRINUSE' && port < lastPort) resolve(listenLoopback(server, port + 1, lastPort));
                else reject(error);
            };
            server.once('error', onError);
            server.once('listening', onListening);
            server.listen(port, '127.0.0.1');
        });
    });
}
module.exports = { isAllowedLocalRequest, listenLoopback };
